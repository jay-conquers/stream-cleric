/**
 * Overlay layout file, version 1.
 * A missing file is not a layout. The reader reports that separately, and this
 * normalizer does not invent one. A newer file is refused whole, not trimmed
 * into a partial layout.
 */

import { presetQuery, type ChatBoxRect } from "./chat-overlay";
import { storedFontId } from "./font-file";
import { jsonObject, scalarText } from "./record";
import { STREAM_EVENT_KINDS, type StreamEventKind } from "./stream-event";
import type { LivePlatform, LiveValueKey } from "./live-snapshot";
import type { InstalledPackageSummary } from "./widget-package";

export const OVERLAY_LAYOUT_VERSION = 1 as const;
export const MAX_LAYOUTS = 32;
export const MAX_WIDGETS = 32;
export const MAX_PACKAGE_WIDGETS = 8;
/**
 * Smallest canvas edge. 640×360 and 854×480 are common stream sizes, and both
 * edges of those sizes have to fit. Existing layouts are 1920×1080 or larger,
 * so lowering this floor does not rewrite them. 3840 still covers 4K landscape
 * and 4K portrait.
 */
export const MIN_CANVAS = 360;
export const MAX_CANVAS = 3840;
export const DEFAULT_CANVAS_WIDTH = 1920;
export const DEFAULT_CANVAS_HEIGHT = 1080;
export const MIN_FADE_MS = 50;
export const MAX_FADE_MS = 500;
export const DEFAULT_FADE_MS = 200;
export const SETTINGS_LIMIT = 32 * 1024;
export const TIMER_DURATION_DEFAULT = 60;
export const TIMER_DURATION_MIN = 1;
export const TIMER_DURATION_MAX = 24 * 60 * 60;
/** A `/ws/layout` frame larger than this is refused and not sent. */
export const LAYOUT_FRAME_LIMIT = 256 * 1024;
/** Speech height used when the card has not been measured on a page. */
export const DEFAULT_SPEECH_WIDGET_HEIGHT = 160;

export const BUILTIN_WIDGET_TYPES = [
  "builtin.chat",
  "builtin.alerts",
  "builtin.speech",
  "builtin.shoutout",
  "builtin.event-list",
  "builtin.goal",
  "builtin.label",
  "builtin.image",
  "builtin.video",
  "builtin.timer",
  "builtin.now-playing",
  "builtin.poll",
] as const;

export type BuiltinWidgetType = (typeof BUILTIN_WIDGET_TYPES)[number];

const SINGLETONS = new Set<string>(["builtin.chat", "builtin.alerts", "builtin.speech", "builtin.shoutout"]);
const GOAL_KINDS = ["follow", "sub", "cheer", "tip", "custom"] as const;
const TIMER_MODES = ["countdown", "countup", "uptime"] as const;
const ALIGNS = ["left", "center", "right"] as const;
const WIDGET_NAMES: Record<string, string> = {
  "builtin.chat": "Chat",
  "builtin.alerts": "Alerts",
  "builtin.speech": "Speech",
  "builtin.shoutout": "Shoutout clip",
  "builtin.event-list": "Event list",
  "builtin.goal": "Goal",
  "builtin.label": "Label",
  "builtin.image": "Image",
  "builtin.video": "Video",
  "builtin.timer": "Timer",
  "builtin.now-playing": "Now playing",
  "builtin.poll": "Poll",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TYPE_ID = /^[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/;
const PACKAGE_ID = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const MEDIA_ID = /^[a-f0-9]{16,64}$/;
const COLOR = /^#[0-9a-f]{6}$/;
const SHARED_CANVAS = { width: MAX_CANVAS, height: MAX_CANVAS };
const DEFAULT_CANVAS = { width: DEFAULT_CANVAS_WIDTH, height: DEFAULT_CANVAS_HEIGHT };

export interface WidgetTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export interface LayoutWidget {
  id: string;
  type: string;
  name: string;
  z: number;
  locked: boolean;
  hidden: boolean;
  opacity: number;
  transform: WidgetTransform;
  settings: Record<string, unknown>;
  packageId: string | null;
}

export interface LayoutOverride {
  id: string;
  transform: WidgetTransform;
}

export interface OverlayLayout {
  id: string;
  name: string;
  width: number;
  height: number;
  grid: number;
  snap: boolean;
  guides: boolean;
  /** Which platform fills `{game}` when more than one is live. Not an account id. */
  primaryPlatform: LivePlatform;
  widgets: LayoutWidget[];
  sharedIds: string[];
  overrides: LayoutOverride[];
}

export interface SceneBinding {
  sceneUuid: string;
  sceneName: string;
  layoutId: string;
}

export interface SceneMap {
  defaultLayoutId: string;
  transition: "cut" | "fade";
  fadeMs: number;
  map: SceneBinding[];
}

export interface OverlayLayoutFile {
  version: 1;
  activeId: string;
  layouts: OverlayLayout[];
  sharedWidgets: LayoutWidget[];
  scenes: SceneMap;
}

/** A widget as one layout will show it. `placeholder` widgets are kept and not executed. */
export interface ResolvedWidget extends LayoutWidget {
  placeholder: boolean;
  shared: boolean;
}

export interface ResolvedLayout {
  id: string;
  name: string;
  width: number;
  height: number;
  grid: number;
  snap: boolean;
  guides: boolean;
  primaryPlatform: LivePlatform;
  widgets: ResolvedWidget[];
}

/** The `/ws/layout` payload. `fadeMs` is present only when `transition` is `fade`. */
export interface LayoutMessage {
  type: "layout";
  transition: "cut" | "fade";
  fadeMs?: number;
  layout: ResolvedLayout;
  /** Set while a live drag is moving this widget. Absent on a saved commit. */
  dragging?: string;
}

/** What the desk canvas reads. The layout file stays on disk. */
export interface OverlayLayoutScreen {
  active: boolean;
  notice?: string;
  layout: ResolvedLayout | null;
  layouts: { id: string; name: string }[];
  scenes: SceneMap | null;
  /** Installed packages. Empty when the layout editor is off. Package code runs only in its sandbox. */
  packages?: InstalledPackageSummary[];
  /**
   * Public live strings for the label preview.
   * Absent when the layout editor is off, so the no-file screen stays unchanged.
   */
  liveValues?: Partial<Record<LiveValueKey, string>>;
}

/** A canvas edit from the layout editor. Size is the open layout only. */
export interface OverlayCanvasPatch {
  snap?: boolean;
  guides?: boolean;
  width?: number;
  height?: number;
  /** How widgets move when the size changes. Ignored when `widgets` is set. */
  fit?: "scale" | "keep";
  /** Undo restores these positions instead of scaling a second time. Alerts are ignored. */
  widgets?: { id: string; transform: WidgetTransform }[];
}

/** A poll can build a new object with the same numbers. That is not a change. */
export function sameOverlayScreen(
  left: OverlayLayoutScreen | null | undefined,
  right: OverlayLayoutScreen | null | undefined,
): boolean {
  return samePlain(left, right);
}

function samePlain(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!samePlain(left[index], right[index])) return false;
    }
    return true;
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !samePlain(a[key], b[key])) return false;
  }
  return true;
}

export interface SceneQuery {
  sceneUuid?: string;
  sceneName?: string;
}

export type OverlayLayoutResult =
  | { ok: true; file: OverlayLayoutFile }
  | { ok: false; reason: "version" | "shape" | "layout-cap"; message: string };

export interface NormalizeOverlayOptions {
  /** Installed package ids. Any other package widget stays in the file as a placeholder. */
  installedPackageIds?: readonly string[];
}

interface DraftLayout {
  id: string;
  name: string;
  width: number;
  height: number;
  grid: number;
  snap: boolean;
  guides: boolean;
  primaryPlatform: LivePlatform;
  widgets: LayoutWidget[];
  sharedIds: string[];
  overrides: { id: string; transform: unknown }[];
}

interface CanvasSize {
  width: number;
  height: number;
}

export function normalizeOverlayLayout(value: unknown): OverlayLayoutResult {
  const root = jsonObject(value);
  if (!root) {
    return { ok: false, reason: "shape", message: "This overlay layout is not a JSON object. It was left unchanged." };
  }
  const version = versionProblem(root);
  if (version) return { ok: false, reason: "version", message: version };
  const row = jsonObject(stripPassword(root));
  if (!row) {
    return { ok: false, reason: "shape", message: "This overlay layout is not a JSON object. It was left unchanged." };
  }
  const entries = Array.isArray(row.layouts) ? row.layouts.filter((item) => jsonObject(item)) : [];
  if (entries.length > MAX_LAYOUTS) {
    return {
      ok: false,
      reason: "layout-cap",
      message: `This overlay layout has ${entries.length} layouts. This build keeps at most ${MAX_LAYOUTS}. It was left unchanged.`,
    };
  }

  const sharedWidgets = parseShared(row.sharedWidgets);
  const shared = new Map(sharedWidgets.map((widget) => [widget.id, widget]));
  const drafts: DraftLayout[] = [];
  const layoutIds = new Set<string>();
  for (const entry of entries) {
    const layout = parseLayout(entry);
    if (!layout || layoutIds.has(layout.id)) continue;
    layoutIds.add(layout.id);
    drafts.push(layout);
  }
  const localIds = new Set<string>();
  const layouts = drafts.map((layout) => composeLayout(layout, shared, localIds));
  const ids = layouts.map((layout) => layout.id);
  const activeSlug = layoutSlug(row.activeId);
  const activeId = ids.includes(activeSlug) ? activeSlug : (ids[0] ?? "");
  return {
    ok: true,
    file: {
      version: 1,
      activeId,
      layouts,
      sharedWidgets,
      scenes: parseScenes(row.scenes, ids, activeId),
    },
  };
}

/** Widgets on one layout: shared instances first, then widgets that exist only there. Alerts always fill that layout. */
export function resolveLayout(
  file: OverlayLayoutFile,
  layoutId: string,
  options?: NormalizeOverlayOptions,
): ResolvedLayout | null {
  const layout = file.layouts.find((item) => item.id === layoutId);
  if (!layout) return null;
  const installed = new Set(options?.installedPackageIds ?? []);
  const shared = new Map(file.sharedWidgets.map((widget) => [widget.id, widget]));
  const overrides = new Map(layout.overrides.map((item) => [item.id, item.transform]));
  const widgets: ResolvedWidget[] = [];
  const push = (widget: LayoutWidget, isShared: boolean) => {
    const alerts = widget.type === "builtin.alerts";
    const transform = alerts
      ? fullCanvas(layout)
      : clampTransform(isShared ? (overrides.get(widget.id) ?? widget.transform) : widget.transform, layout.width, layout.height);
    widgets.push({
      ...widget,
      locked: alerts ? true : widget.locked,
      transform,
      packageId: isBuiltin(widget.type) ? null : widget.packageId,
      placeholder: isBuiltin(widget.type) ? false : !(widget.packageId !== null && installed.has(widget.packageId)),
      shared: isShared,
    });
  };
  for (const id of layout.sharedIds) {
    const widget = shared.get(id);
    if (widget) push(widget, true);
  }
  for (const widget of layout.widgets) push(widget, false);
  return {
    id: layout.id,
    name: layout.name,
    width: layout.width,
    height: layout.height,
    grid: layout.grid,
    snap: layout.snap,
    guides: layout.guides,
    primaryPlatform: layout.primaryPlatform,
    widgets,
  };
}

/** Uuid match, then an exact scene name, then the default layout. */
export function layoutIdForScene(file: OverlayLayoutFile, scene: SceneQuery): string {
  if (scene.sceneUuid) {
    const byUuid = file.scenes.map.find((row) => row.sceneUuid === scene.sceneUuid);
    if (byUuid) return byUuid.layoutId;
  }
  if (scene.sceneName) {
    const byName = file.scenes.map.find((row) => row.sceneName === scene.sceneName);
    if (byName) return byName.layoutId;
  }
  return file.scenes.defaultLayoutId;
}

export function layoutMessage(file: OverlayLayoutFile, layoutId: string, options?: NormalizeOverlayOptions): LayoutMessage | null {
  const layout = resolveLayout(file, layoutId, options);
  if (!layout) return null;
  if (file.scenes.transition === "fade") {
    return { type: "layout", transition: "fade", fadeMs: file.scenes.fadeMs, layout };
  }
  return { type: "layout", transition: "cut", layout };
}

/** No message when the scene already shows that layout. A later switch must not replay in-flight audio. */
export function sceneLayoutMessage(
  file: OverlayLayoutFile,
  scene: SceneQuery,
  showingId: string,
  options?: NormalizeOverlayOptions,
): LayoutMessage | null {
  const layoutId = layoutIdForScene(file, scene);
  if (!layoutId || layoutId === showingId) return null;
  return layoutMessage(file, layoutId, options);
}

/** A move writes an override on this layout only. Alerts have no per-layout position. */
export function positionSharedWidget(
  file: OverlayLayoutFile,
  layoutId: string,
  widgetId: string,
  transform: WidgetTransform,
): OverlayLayoutFile {
  const shared = file.sharedWidgets.find((widget) => widget.id === widgetId);
  const layout = file.layouts.find((item) => item.id === layoutId);
  if (!shared || !layout || shared.type === "builtin.alerts" || !layout.sharedIds.includes(widgetId)) return file;
  const next = structuredClone(file);
  const target = next.layouts.find((item) => item.id === layoutId);
  if (!target) return file;
  const entry = { id: widgetId, transform };
  const index = target.overrides.findIndex((item) => item.id === widgetId);
  if (index >= 0) target.overrides[index] = entry;
  else target.overrides.push(entry);
  const normalized = normalizeOverlayLayout(next);
  return normalized.ok ? normalized.file : file;
}

/**
 * A second layout includes the same shared widgets. Local widgets are copied
 * under new ids. The active layout stays where it is, so the unpinned source
 * does not jump.
 */
export function duplicateLayout(file: OverlayLayoutFile, sourceId: string, nextId?: string): OverlayLayoutFile {
  if (file.layouts.length >= MAX_LAYOUTS) throw new Error(`This build keeps at most ${MAX_LAYOUTS} layouts.`);
  const source = file.layouts.find((item) => item.id === sourceId);
  if (!source) throw new Error("That layout is not in this file.");
  const used = new Set(file.layouts.map((item) => item.id));
  const id = freshLayoutId(used, nextId);
  const next = structuredClone(file);
  next.layouts.push({
    ...structuredClone(source),
    id,
    name: `${source.name} copy`.slice(0, 80),
    widgets: source.widgets.map((widget) => ({ ...structuredClone(widget), id: crypto.randomUUID() })),
    overrides: structuredClone(source.overrides),
    sharedIds: [...source.sharedIds],
  });
  const normalized = normalizeOverlayLayout(next);
  if (!normalized.ok) throw new Error(normalized.message);
  return normalized.file;
}

/** One layout's combined-value platform. Anything else stays Twitch. */
export function setLayoutPrimary(file: OverlayLayoutFile, layoutId: string, platform: LivePlatform): OverlayLayoutFile {
  const source = file.layouts.find((item) => item.id === layoutId);
  if (!source) throw new Error("That layout is not in this file.");
  const next = structuredClone(file);
  const layout = next.layouts.find((item) => item.id === layoutId);
  if (!layout) throw new Error("That layout is not in this file.");
  layout.primaryPlatform = primaryPlatformOf(platform);
  const normalized = normalizeOverlayLayout(next);
  if (!normalized.ok) throw new Error(normalized.message);
  return normalized.file;
}

function primaryPlatformOf(value: unknown): LivePlatform {
  return value === "youtube" || value === "kick" || value === "rumble" ? value : "twitch";
}

/** Widgets that appear or disappear. A widget in both layouts does not fade, even when it moves. */
export function crossingWidgets(
  previous: readonly { id: string; hidden: boolean; transform: WidgetTransform }[],
  next: readonly { id: string; hidden: boolean; transform: WidgetTransform }[],
): { entering: string[]; leaving: string[] } {
  const before = new Map(previous.filter((widget) => !widget.hidden).map((widget) => [widget.id, widget]));
  const after = new Map(next.filter((widget) => !widget.hidden).map((widget) => [widget.id, widget]));
  const entering: string[] = [];
  const leaving: string[] = [];
  for (const id of after.keys()) if (!before.has(id)) entering.push(id);
  for (const id of before.keys()) if (!after.has(id)) leaving.push(id);
  return { entering, leaving };
}

/** Use this position on every layout: write the shared transform and clear overrides. */
export function useSharedPositionOnEveryLayout(file: OverlayLayoutFile, layoutId: string, widgetId: string): OverlayLayoutFile {
  const resolved = resolveLayout(file, layoutId);
  const widget = resolved?.widgets.find((item) => item.id === widgetId && item.shared);
  if (!widget || widget.type === "builtin.alerts") return file;
  const next = structuredClone(file);
  const shared = next.sharedWidgets.find((item) => item.id === widgetId);
  if (!shared) return file;
  shared.transform = widget.transform;
  for (const layout of next.layouts) layout.overrides = layout.overrides.filter((item) => item.id !== widgetId);
  const normalized = normalizeOverlayLayout(next);
  return normalized.ok ? normalized.file : file;
}

/** The layout message, or an error when it cannot be sent. */
export function layoutFrame(file: OverlayLayoutFile, options?: NormalizeOverlayOptions): LayoutMessage {
  const message = layoutMessage(file, file.activeId, options);
  if (!message) throw new Error("The layout file has no active layout.");
  const bytes = new TextEncoder().encode(JSON.stringify(message)).length;
  if (bytes > LAYOUT_FRAME_LIMIT) throw new Error("The layout is larger than 256 KiB.");
  return message;
}

/**
 * Speech widget box from the card percents. `cardX` is the center of the card,
 * because the legacy card is placed with `left: x%` and `translateX(-x%)`.
 */
export function speechTransformFromCard(input: {
  cardX: number;
  cardY: number;
  cardWidth: number;
  canvasWidth?: number;
  canvasHeight?: number;
  height?: number;
}): WidgetTransform {
  const canvasWidth = input.canvasWidth ?? DEFAULT_CANVAS_WIDTH;
  const canvasHeight = input.canvasHeight ?? DEFAULT_CANVAS_HEIGHT;
  const widthPercent = clamp(input.cardWidth, 10, 100);
  const centerPercent = clamp(input.cardX, 0, 100);
  const width = Math.round((widthPercent / 100) * canvasWidth);
  const center = Math.round((centerPercent / 100) * canvasWidth);
  return {
    x: Math.round(center - width / 2),
    y: Math.round((clamp(input.cardY, 0, 90) / 100) * canvasHeight),
    width,
    height: input.height ?? DEFAULT_SPEECH_WIDGET_HEIGHT,
    rotation: 0,
  };
}

/** Card percents from a speech widget. The center of the box is `cardX`. */
export function cardPercentsFromSpeech(
  transform: WidgetTransform,
  canvasWidth = DEFAULT_CANVAS_WIDTH,
  canvasHeight = DEFAULT_CANVAS_HEIGHT,
): { cardX: number; cardY: number; cardWidth: number } {
  const width = Math.max(1, transform.width);
  const center = transform.x + width / 2;
  return {
    cardX: clampInt(Math.round((center / canvasWidth) * 100), 0, 100),
    cardY: clampInt(Math.round((transform.y / canvasHeight) * 100), 0, 90),
    cardWidth: clampInt(Math.round((width / canvasWidth) * 100), 10, 100),
  };
}

/**
 * The file written by "Use the layout editor": one Main layout and three shared
 * widgets. Alerts are locked to the canvas by the normalizer. Speech is included
 * even when the card is hidden.
 */
export function buildAdoptedLayout(input: {
  presetId: string;
  chatRect: ChatBoxRect;
  cardX: number;
  cardY: number;
  cardWidth: number;
  speechHeight?: number;
  width?: number;
  height?: number;
  ids?: { chat: string; alerts: string; speech: string };
}): OverlayLayoutFile {
  const ids = input.ids ?? {
    chat: crypto.randomUUID(),
    alerts: crypto.randomUUID(),
    speech: crypto.randomUUID(),
  };
  const width = input.width ?? DEFAULT_CANVAS_WIDTH;
  const height = input.height ?? DEFAULT_CANVAS_HEIGHT;
  const raw = {
    version: OVERLAY_LAYOUT_VERSION,
    activeId: "main",
    layouts: [
      {
        id: "main",
        name: "Main",
        width,
        height,
        grid: 8,
        snap: true,
        guides: true,
        widgets: [],
        sharedIds: [ids.chat, ids.alerts, ids.speech],
        overrides: [],
      },
    ],
    sharedWidgets: [
      adoptedWidget("builtin.chat", ids.chat, "Chat", 1, {
        x: input.chatRect.left,
        y: input.chatRect.top,
        width: input.chatRect.width,
        height: input.chatRect.height,
        rotation: 0,
      }, { presetId: input.presetId }),
      adoptedWidget("builtin.alerts", ids.alerts, "Alerts", 2, {
        x: 0,
        y: 0,
        width,
        height,
        rotation: 0,
      }, {}),
      adoptedWidget("builtin.speech", ids.speech, "Speech", 3, speechTransformFromCard({
        cardX: input.cardX,
        cardY: input.cardY,
        cardWidth: input.cardWidth,
        canvasWidth: width,
        canvasHeight: height,
        height: input.speechHeight,
      }), {}),
    ],
    scenes: { defaultLayoutId: "main", transition: "cut", fadeMs: DEFAULT_FADE_MS, map: [] },
  };
  const normalized = normalizeOverlayLayout(raw);
  if (!normalized.ok) throw new Error(normalized.message);
  return normalized.file;
}

function adoptedWidget(
  type: string,
  id: string,
  name: string,
  z: number,
  transform: WidgetTransform,
  settings: Record<string, unknown>,
): LayoutWidget {
  return {
    id,
    type,
    name,
    z,
    locked: false,
    hidden: false,
    opacity: 1,
    transform,
    settings,
    packageId: null,
  };
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function versionProblem(row: Record<string, unknown>): string | null {
  if (row.version === OVERLAY_LAYOUT_VERSION) return null;
  if (typeof row.version === "number" && Number.isFinite(row.version) && row.version > 1) {
    return `This overlay layout was saved by a newer Stream Cleric (version ${row.version}). It was left unchanged.`;
  }
  return "This overlay layout is not version 1. It was left unchanged.";
}

function parseShared(value: unknown): LayoutWidget[] {
  if (!Array.isArray(value)) return [];
  const widgets: LayoutWidget[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const widget = parseWidget(item, SHARED_CANVAS, DEFAULT_CANVAS);
    if (!widget || seen.has(widget.id)) continue;
    seen.add(widget.id);
    widgets.push(widget);
  }
  return widgets;
}

function parseLayout(value: unknown): DraftLayout | null {
  const row = jsonObject(value);
  if (!row) return null;
  const id = layoutSlug(row.id);
  if (!id) return null;
  const width = integer(row.width, DEFAULT_CANVAS_WIDTH, MIN_CANVAS, MAX_CANVAS);
  const height = integer(row.height, DEFAULT_CANVAS_HEIGHT, MIN_CANVAS, MAX_CANVAS);
  const canvas = { width, height };
  const widgets: LayoutWidget[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(row.widgets) ? row.widgets : []) {
    const widget = parseWidget(item, canvas, canvas);
    if (!widget || seen.has(widget.id)) continue;
    seen.add(widget.id);
    widgets.push(widget);
  }
  return {
    id,
    name: clippedName(row.name, "Layout"),
    width,
    height,
    grid: integer(row.grid, 8, 1, 128),
    snap: flag(row.snap, true),
    guides: flag(row.guides, true),
    primaryPlatform: primaryPlatformOf(row.primaryPlatform),
    widgets,
    sharedIds: uniqueStrings(Array.isArray(row.sharedIds) ? row.sharedIds.flatMap((item) => {
      const id = uuid(item);
      return id ? [id] : [];
    }) : []),
    overrides: parseOverrides(row.overrides),
  };
}

/**
 * Shared ids are applied first, then local widgets. The first chat, alerts, or
 * speech wins. Package widgets stop at eight, and the layout stops at 32.
 */
function composeLayout(layout: DraftLayout, shared: Map<string, LayoutWidget>, localIds: Set<string>): OverlayLayout {
  const seen = new Set<string>();
  const singletons = new Set<string>();
  const chosen: { widget: LayoutWidget; shared: boolean }[] = [];
  const consider = (widget: LayoutWidget | undefined, isShared: boolean) => {
    if (!widget || seen.has(widget.id)) return;
    if (!isShared && (shared.has(widget.id) || localIds.has(widget.id))) return;
    if (SINGLETONS.has(widget.type)) {
      if (singletons.has(widget.type)) return;
      singletons.add(widget.type);
    }
    seen.add(widget.id);
    chosen.push({ widget, shared: isShared });
  };
  for (const id of layout.sharedIds) consider(shared.get(id), true);
  for (const widget of layout.widgets) consider(widget, false);

  let packages = 0;
  const kept: { widget: LayoutWidget; shared: boolean }[] = [];
  for (const item of chosen) {
    if (kept.length >= MAX_WIDGETS) break;
    if (item.widget.packageId) {
      if (packages >= MAX_PACKAGE_WIDGETS) continue;
      packages += 1;
    }
    kept.push(item);
  }
  for (const item of kept) {
    if (!item.shared) localIds.add(item.widget.id);
  }
  const sharedIds = kept.filter((item) => item.shared).map((item) => item.widget.id);
  const overrides: LayoutOverride[] = [];
  for (const item of layout.overrides) {
    if (!sharedIds.includes(item.id)) continue;
    const widget = shared.get(item.id);
    if (!widget || widget.type === "builtin.alerts") continue;
    const transform = clampTransform(item.transform, layout.width, layout.height);
    const sharedTransform = clampTransform(widget.transform, layout.width, layout.height);
    if (sameTransform(transform, sharedTransform)) continue;
    overrides.push({ id: item.id, transform });
  }
  return {
    id: layout.id,
    name: layout.name,
    width: layout.width,
    height: layout.height,
    grid: layout.grid,
    snap: layout.snap,
    guides: layout.guides,
    primaryPlatform: layout.primaryPlatform,
    widgets: kept.filter((item) => !item.shared).map((item) => item.widget),
    sharedIds,
    overrides,
  };
}

function parseWidget(value: unknown, canvas: CanvasSize, alertsCanvas: CanvasSize): LayoutWidget | null {
  const row = jsonObject(value);
  if (!row) return null;
  const id = uuid(row.id);
  const type = widgetType(row.type);
  if (!id || !type) return null;
  const alerts = type === "builtin.alerts";
  return {
    id,
    type,
    name: clippedName(row.name, WIDGET_NAMES[type] ?? type.slice(0, 80)),
    z: integer(row.z, 0, -100_000, 100_000),
    locked: alerts ? true : flag(row.locked, false),
    hidden: flag(row.hidden, false),
    opacity: round2(clamp(number(row.opacity, 1), 0, 1)),
    transform: alerts ? fullCanvas(alertsCanvas) : clampTransform(row.transform, canvas.width, canvas.height),
    settings: settingsFor(type, row.settings),
    packageId: isBuiltin(type) ? null : packageIdOf(row.packageId),
  };
}

function parseOverrides(value: unknown): { id: string; transform: unknown }[] {
  if (!Array.isArray(value)) return [];
  const overrides: { id: string; transform: unknown }[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const row = jsonObject(item);
    if (!row) continue;
    const id = uuid(row.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    overrides.push({ id, transform: row.transform });
  }
  return overrides;
}

function parseScenes(value: unknown, layoutIds: string[], fallbackId: string): SceneMap {
  const row = jsonObject(value) ?? {};
  const known = new Set(layoutIds);
  const preferred = layoutSlug(row.defaultLayoutId);
  const defaultLayoutId = known.has(preferred) ? preferred : fallbackId;
  const map: SceneBinding[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(row.map) ? row.map : []) {
    const entry = jsonObject(item);
    if (!entry) continue;
    const sceneUuid = uuid(entry.sceneUuid);
    if (!sceneUuid || seen.has(sceneUuid)) continue;
    const requested = layoutSlug(entry.layoutId);
    const layoutId = known.has(requested) ? requested : defaultLayoutId;
    if (!layoutId) continue;
    seen.add(sceneUuid);
    map.push({
      sceneUuid,
      sceneName: typeof entry.sceneName === "string" ? entry.sceneName.trim().slice(0, 256) : "",
      layoutId,
    });
  }
  return {
    defaultLayoutId,
    transition: row.transition === "fade" ? "fade" : "cut",
    fadeMs: integer(row.fadeMs, DEFAULT_FADE_MS, MIN_FADE_MS, MAX_FADE_MS),
    map,
  };
}

function settingsFor(type: string, value: unknown): Record<string, unknown> {
  const row = jsonObject(value) ?? {};
  if (!isBuiltin(type)) return jsonSettings(row);
  const settings = builtinSettings(type, row);
  return jsonBytes(settings) > SETTINGS_LIMIT ? {} : settings;
}

function builtinSettings(type: BuiltinWidgetType, raw: Record<string, unknown>): Record<string, unknown> {
  switch (type) {
    case "builtin.chat":
      return { presetId: presetQuery(typeof raw.presetId === "string" ? raw.presetId : undefined) };
    case "builtin.alerts":
      return textFace(raw);
    case "builtin.speech":
    case "builtin.shoutout":
      return {};
    case "builtin.event-list":
      return { kinds: eventKinds(raw.kinds), ...textFace(raw) };
    case "builtin.goal":
      return {
        kind: oneOf(raw.kind, GOAL_KINDS, "follow"),
        label: textSetting(raw.label, 80, ""),
        target: integer(raw.target, 1, 1, 1_000_000_000),
        current: integer(raw.current, 0, 0, 1_000_000_000),
        resetOnStreamStart: flag(raw.resetOnStreamStart, false),
        ...textFace(raw),
      };
    case "builtin.label":
      return {
        text: textSetting(raw.text, 200, "Label"),
        color: colorSetting(raw.color),
        size: integer(raw.size, 48, 12, 160),
        align: oneOf(raw.align, ALIGNS, "left"),
        ...textFace(raw),
      };
    case "builtin.image":
      return { mediaId: mediaId(raw.mediaId), fit: raw.fit === "cover" ? "cover" : "contain" };
    case "builtin.video":
      return {
        mediaId: mediaId(raw.mediaId),
        loop: flag(raw.loop, true),
        muted: flag(raw.muted, true),
        volume: round2(clamp(number(raw.volume, 1), 0, 1)),
      };
    case "builtin.timer":
      return {
        mode: oneOf(raw.mode, TIMER_MODES, "countdown"),
        durationSec: integer(raw.durationSec, TIMER_DURATION_DEFAULT, TIMER_DURATION_MIN, TIMER_DURATION_MAX),
        ...textFace(raw),
      };
    case "builtin.now-playing":
      return { timerId: textSetting(raw.timerId, 64, "").trim(), ...textFace(raw) };
    case "builtin.poll":
      return {};
  }
}

function jsonSettings(value: Record<string, unknown>): Record<string, unknown> {
  const stripped = stripPassword(value);
  const row = jsonObject(stripped);
  if (!row) return {};
  try {
    if (jsonBytes(row) > SETTINGS_LIMIT) return {};
  } catch {
    return {};
  }
  return row;
}

function eventKinds(value: unknown): StreamEventKind[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>(STREAM_EVENT_KINDS);
  const kinds: StreamEventKind[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !allowed.has(item) || kinds.includes(item as StreamEventKind)) continue;
    kinds.push(item as StreamEventKind);
  }
  return kinds;
}

function isBuiltin(type: string): type is BuiltinWidgetType {
  return (BUILTIN_WIDGET_TYPES as readonly string[]).includes(type);
}

function widgetType(value: unknown): string {
  if (typeof value !== "string") return "";
  const type = value.trim().toLowerCase();
  return TYPE_ID.test(type) ? type : "";
}

function packageIdOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase();
  if (!id || id.includes("://") || id.includes("/") || id.includes("\\") || id.startsWith("builtin.")) return null;
  return PACKAGE_ID.test(id) ? id : null;
}

function fullCanvas(canvas: CanvasSize): WidgetTransform {
  return { x: 0, y: 0, width: canvas.width, height: canvas.height, rotation: 0 };
}

function clampTransform(value: unknown, canvasWidth: number, canvasHeight: number): WidgetTransform {
  const row = jsonObject(value) ?? {};
  return {
    x: round2(clamp(number(row.x, 0), -canvasWidth * 2, canvasWidth * 2)),
    y: round2(clamp(number(row.y, 0), -canvasHeight * 2, canvasHeight * 2)),
    width: round2(clamp(number(row.width, 320), 16, canvasWidth * 2)),
    height: round2(clamp(number(row.height, 180), 16, canvasHeight * 2)),
    rotation: wrapRotation(number(row.rotation, 0)),
  };
}

function sameTransform(left: WidgetTransform, right: WidgetTransform): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height && left.rotation === right.rotation;
}

/** Degrees wrapped into -180..180. 180 and -180 both stay, since both are in range. */
function wrapRotation(value: number): number {
  if (!Number.isFinite(value)) return 0;
  let degrees = value % 360;
  if (degrees > 180) degrees -= 360;
  else if (degrees < -180) degrees += 360;
  return round2(degrees);
}

function layoutSlug(value: unknown): string {
  return scalarText(value).toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32);
}

function freshLayoutId(used: Set<string>, preferred?: string): string {
  const requested = layoutSlug(preferred);
  if (requested && !used.has(requested)) return requested;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = `copy${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    if (!used.has(id)) return id;
  }
  throw new Error("Could not name the new layout.");
}

function uuid(value: unknown): string {
  const text = scalarText(value).toLowerCase();
  return UUID.test(text) ? text : "";
}

function clippedName(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 80) : fallback;
}

function textSetting(value: unknown, max: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  return value.length > max ? value.slice(0, max) : value;
}

/** Empty is the system font. A saved CSS family becomes empty. A missing import keeps the family name for the editor notice. */
function textFace(raw: Record<string, unknown>): { fontId: string; smoothing: boolean; missingFont?: string } {
  const fontId = storedFontId(raw.fontId, raw.fontFamily);
  const face: { fontId: string; smoothing: boolean; missingFont?: string } = {
    fontId,
    smoothing: raw.smoothing !== false,
  };
  if (!fontId) {
    const missing = missingFontName(raw.missingFont);
    if (missing) face.missingFont = missing;
  }
  return face;
}

function missingFontName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").slice(0, 200);
}

function colorSetting(value: unknown): string {
  if (typeof value !== "string") return "#ffffff";
  const color = value.trim().toLowerCase();
  return COLOR.test(color) ? color : "#ffffff";
}

function mediaId(value: unknown): string {
  if (typeof value !== "string") return "";
  const id = value.trim().toLowerCase();
  return MEDIA_ID.test(id) ? id : "";
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function number(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return clamp(Math.round(value), min, max);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Custom resolution check. An empty pair, a decimal, and a size outside
 * 360–3840 each get their own sentence. The normalizer still clamps a file
 * that is already on disk so an older layout keeps loading.
 */
export function canvasSizeProblem(width: unknown, height: unknown): string | null {
  if (edgeMissing(width) && edgeMissing(height)) return "Enter a width and a height.";
  return edgeProblem(width, "Width") ?? edgeProblem(height, "Height");
}

export function readCanvasSize(width: unknown, height: unknown): { width: number; height: number } {
  const problem = canvasSizeProblem(width, height);
  if (problem) throw new Error(problem);
  return { width: edgeNumber(width), height: edgeNumber(height) };
}

function edgeMissing(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === "string" && value.trim() === "";
}

function edgeProblem(value: unknown, label: string): string | null {
  if (edgeMissing(value)) return `Enter a ${label.toLowerCase()}.`;
  const parsed = edgeNumberOrNull(value);
  if (parsed === null) return `${label} must be a whole number.`;
  if (parsed < MIN_CANVAS || parsed > MAX_CANVAS) return `${label} must be from ${MIN_CANVAS} to ${MAX_CANVAS}.`;
  return null;
}

function edgeNumber(value: unknown): number {
  const parsed = edgeNumberOrNull(value);
  if (parsed === null) throw new Error("Width and height must be whole numbers.");
  return parsed;
}

function edgeNumberOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function stripPassword(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripPassword(item));
  const row = jsonObject(value);
  if (!row) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(row)) {
    if (key === "password") continue;
    out[key] = stripPassword(item);
  }
  return out;
}
