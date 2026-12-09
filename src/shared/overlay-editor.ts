/**
 * Editor math for the overlay canvas.
 * Positions stay in stream pixels. The desk scales them for the preview.
 * This file does not read the layout file and does not import Node.
 */

import {
  canvasSizeProblem,
  normalizeOverlayLayout,
  resolveLayout,
  type OverlayLayoutFile,
  type ResolvedWidget,
  type WidgetTransform,
} from "./overlay-layout";

export const LIVE_DRAG_DEFAULT = false;
export const UNDO_LIMIT = 20;
export const NUDGE_PX = 1;
export const NUDGE_SHIFT_PX = 10;
export const MIN_WIDGET_PX = 16;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;

export const NUDGE_HINT = "Arrow keys move the selection 1 px. Shift moves 10 px.";
export const ROTATE_HINT = "Brackets rotate 15°. Shift rotates 1°.";
export const SNAP_PX = 6;
export const ROTATE_STEP = 15;
export const ROTATE_FINE = 1;
export const DUPLICATE_OFFSET = 24;
export const DUPLICATE_REFUSAL = "Chat, alerts, and speech already have their one widget.";

export type NudgeDirection = "left" | "right" | "up" | "down";
export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export type NumberField = "x" | "y" | "width" | "height" | "rotation";
export type ZMove = "forward" | "backward" | "front" | "back";
export type DragMode = "move" | ResizeHandle;

export interface EditorHistory {
  undo: EditorEdit[];
  redo: EditorEdit[];
}

export interface WidgetPresence {
  locked: boolean;
  hidden: boolean;
}

export interface StackRow {
  id: string;
  z: number;
}

export interface CanvasSnapshot {
  width: number;
  height: number;
  widgets: { id: string; transform: WidgetTransform }[];
}

export type EditorEdit =
  | { kind: "transform"; widgetId: string; before: WidgetTransform; after: WidgetTransform }
  | { kind: "presence"; widgetId: string; before: WidgetPresence; after: WidgetPresence }
  | { kind: "stack"; before: StackRow[]; after: StackRow[] }
  | { kind: "add"; widget: ResolvedWidget }
  | { kind: "delete"; widget: ResolvedWidget }
  | { kind: "settings"; widgetId: string; before: Record<string, unknown>; after: Record<string, unknown> }
  | { kind: "canvas"; before: CanvasSnapshot; after: CanvasSnapshot };

/** Landscape first, then portrait. 4K and 480p are both in range. */
export const CANVAS_RESOLUTIONS = [
  { id: "3840x2160", width: 3840, height: 2160, label: "3840×2160 (4K)" },
  { id: "2560x1440", width: 2560, height: 1440, label: "2560×1440 (1440p)" },
  { id: "1920x1080", width: 1920, height: 1080, label: "1920×1080 (1080p)" },
  { id: "1600x900", width: 1600, height: 900, label: "1600×900" },
  { id: "1280x720", width: 1280, height: 720, label: "1280×720 (720p)" },
  { id: "1024x576", width: 1024, height: 576, label: "1024×576" },
  { id: "854x480", width: 854, height: 480, label: "854×480 (480p)" },
  { id: "640x360", width: 640, height: 360, label: "640×360 (360p)" },
  { id: "2160x3840", width: 2160, height: 3840, label: "2160×3840 (4K portrait)" },
  { id: "1440x2560", width: 1440, height: 2560, label: "1440×2560 (portrait)" },
  { id: "1080x1920", width: 1080, height: 1920, label: "1080×1920 (portrait)" },
  { id: "720x1280", width: 720, height: 1280, label: "720×1280 (portrait)" },
] as const;

export const CUSTOM_RESOLUTION = "custom";

export function resolutionChoice(width: number, height: number): string {
  return CANVAS_RESOLUTIONS.find((item) => item.width === width && item.height === height)?.id ?? CUSTOM_RESOLUTION;
}

/** Positions to restore. Alerts are left out because each layout fills them to its own canvas. */
export function canvasSnapshot(layout: {
  width: number;
  height: number;
  widgets: readonly { id: string; type: string; transform: WidgetTransform }[];
}): CanvasSnapshot {
  return {
    width: layout.width,
    height: layout.height,
    widgets: layout.widgets
      .filter((widget) => widget.type !== "builtin.alerts")
      .map((widget) => ({ id: widget.id, transform: { ...widget.transform } })),
  };
}

export interface GuideLine {
  axis: "x" | "y";
  at: number;
}

export type OverlayKeyAction =
  | { type: "nudge"; direction: NudgeDirection; shift: boolean }
  | { type: "rotate"; degrees: number }
  | { type: "duplicate" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "clear" }
  | { type: "fit" }
  | { type: "actual" };

export function emptyHistory(): EditorHistory {
  return { undo: [], redo: [] };
}

/** Alerts stay full canvas. A locked widget is not part of a drag result. */
export function canMoveWidget(widget: { locked: boolean; type: string }): boolean {
  return !widget.locked && widget.type !== "builtin.alerts";
}

export function widgetLabel(widget: { name: string; locked: boolean; hidden: boolean }): string {
  const state = [widget.locked ? "locked" : "", widget.hidden ? "hidden" : ""].filter(Boolean);
  return state.length > 0 ? `${widget.name}, ${state.join(", ")}` : widget.name;
}

/** Top of the list is the front of the canvas (higher z). */
export function layerOrder(widgets: readonly ResolvedWidget[]): ResolvedWidget[] {
  return [...widgets].sort((a, b) => b.z - a.z || a.name.localeCompare(b.name));
}

export function sameTransform(left: WidgetTransform, right: WidgetTransform): boolean {
  return left.x === right.x
    && left.y === right.y
    && left.width === right.width
    && left.height === right.height
    && left.rotation === right.rotation;
}

export function nudgeTransform(current: WidgetTransform, direction: NudgeDirection, shift: boolean): WidgetTransform {
  const step = shift ? NUDGE_SHIFT_PX : NUDGE_PX;
  if (direction === "left") return { ...current, x: current.x - step };
  if (direction === "right") return { ...current, x: current.x + step };
  if (direction === "up") return { ...current, y: current.y - step };
  return { ...current, y: current.y + step };
}

/** Shift+drag keeps the axis with the larger movement. */
export function axisLockDelta(dx: number, dy: number): { dx: number; dy: number } {
  if (Math.abs(dx) >= Math.abs(dy)) return { dx, dy: 0 };
  return { dx: 0, dy };
}

export function pointerDelta(
  start: { x: number; y: number },
  point: { x: number; y: number },
  scale: number,
): { dx: number; dy: number } {
  const safe = scale > 0 ? scale : 1;
  return { dx: (point.x - start.x) / safe, dy: (point.y - start.y) / safe };
}

export function dragTransform(
  start: WidgetTransform,
  dx: number,
  dy: number,
  shift: boolean,
  locked: boolean,
): WidgetTransform {
  if (locked) return { ...start };
  const delta = shift ? axisLockDelta(dx, dy) : { dx, dy };
  return {
    ...start,
    x: Math.round(start.x + delta.dx),
    y: Math.round(start.y + delta.dy),
  };
}

export function resizeTransform(
  start: WidgetTransform,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  locked: boolean,
): WidgetTransform {
  if (locked) return { ...start };
  let x = start.x;
  let y = start.y;
  let width = start.width;
  let height = start.height;
  const west = handle === "w" || handle === "nw" || handle === "sw";
  const east = handle === "e" || handle === "ne" || handle === "se";
  const north = handle === "n" || handle === "nw" || handle === "ne";
  const south = handle === "s" || handle === "sw" || handle === "se";
  if (west) {
    x += dx;
    width -= dx;
  }
  if (east) width += dx;
  if (north) {
    y += dy;
    height -= dy;
  }
  if (south) height += dy;
  if (width < MIN_WIDGET_PX) {
    if (west) x -= MIN_WIDGET_PX - width;
    width = MIN_WIDGET_PX;
  }
  if (height < MIN_WIDGET_PX) {
    if (north) y -= MIN_WIDGET_PX - height;
    height = MIN_WIDGET_PX;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    rotation: start.rotation,
  };
}

export const INSPECTOR_FIELDS = ["x", "y", "width", "height", "rotation"] as const;

/** Spinner and arrow edits commit after this pause. Typed text waits for Enter or blur. */
export const INSPECTOR_STEP_MS = 200;

export function inspectorFieldText(transform: WidgetTransform): Record<NumberField, string> {
  return {
    x: String(transform.x),
    y: String(transform.y),
    width: String(transform.width),
    height: String(transform.height),
    rotation: String(transform.rotation),
  };
}

/** Copy saved numbers into fields that are not focused and have no uncommitted text. */
export function syncInspectorFields(
  current: Record<NumberField, string>,
  shown: WidgetTransform,
  blocked: ReadonlySet<NumberField>,
): Record<NumberField, string> {
  let changed = false;
  const next = { ...current };
  for (const field of INSPECTOR_FIELDS) {
    if (blocked.has(field)) continue;
    const text = String(shown[field]);
    if (next[field] !== text) {
      next[field] = text;
      changed = true;
    }
  }
  return changed ? next : current;
}

/** One spinner or arrow step. A blank field does not step. */
export function stepNumberText(raw: string, direction: 1 | -1, step = 1): string | null {
  const text = raw.trim();
  if (!text) return null;
  const current = Number(text);
  const amount = Number.isFinite(step) && step > 0 ? step : 1;
  if (!Number.isFinite(current)) return null;
  const places = decimalPlaces(amount);
  const scale = 10 ** places;
  const next = Math.round((current + direction * amount) * scale) / scale;
  return String(next);
}

function decimalPlaces(value: number): number {
  const text = String(value);
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : Math.min(6, text.length - dot - 1);
}

/** A blank or non-numeric field is not a commit. Locked widgets are not edited. */
export function commitNumber(
  current: WidgetTransform,
  field: NumberField,
  raw: string,
  locked: boolean,
): WidgetTransform | null {
  if (locked) return null;
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const next = { ...current };
  if (field === "rotation") next.rotation = wrapRotation(value);
  else if (field === "width" || field === "height") next[field] = Math.max(MIN_WIDGET_PX, Math.round(value));
  else next[field] = Math.round(value);
  return sameTransform(current, next) ? null : next;
}

export function recordEdit(history: EditorHistory, edit: EditorEdit): EditorHistory {
  if (!editChanged(edit)) return history;
  const undo = [...history.undo, edit];
  return {
    undo: undo.length > UNDO_LIMIT ? undo.slice(undo.length - UNDO_LIMIT) : undo,
    redo: [],
  };
}

export function undoEdit(history: EditorHistory): { history: EditorHistory; edit: EditorEdit | null } {
  const edit = history.undo[history.undo.length - 1];
  if (!edit) return { history, edit: null };
  const redo = [...history.redo, edit];
  return {
    history: {
      undo: history.undo.slice(0, -1),
      redo: redo.length > UNDO_LIMIT ? redo.slice(redo.length - UNDO_LIMIT) : redo,
    },
    edit,
  };
}

export function redoEdit(history: EditorHistory): { history: EditorHistory; edit: EditorEdit | null } {
  const edit = history.redo[history.redo.length - 1];
  if (!edit) return { history, edit: null };
  const undo = [...history.undo, edit];
  return {
    history: {
      undo: undo.length > UNDO_LIMIT ? undo.slice(undo.length - UNDO_LIMIT) : undo,
      redo: history.redo.slice(0, -1),
    },
    edit,
  };
}

export function overlayKeyAction(input: {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): OverlayKeyAction | null {
  if (input.key === "Escape") return { type: "clear" };
  if (input.key === "ArrowLeft") return { type: "nudge", direction: "left", shift: input.shiftKey };
  if (input.key === "ArrowRight") return { type: "nudge", direction: "right", shift: input.shiftKey };
  if (input.key === "ArrowUp") return { type: "nudge", direction: "up", shift: input.shiftKey };
  if (input.key === "ArrowDown") return { type: "nudge", direction: "down", shift: input.shiftKey };
  const bracket = input.key === "[" || input.key === "{" ? -1 : input.key === "]" || input.key === "}" ? 1 : 0;
  if (bracket !== 0) {
    const fine = input.shiftKey || input.key === "{" || input.key === "}";
    return { type: "rotate", degrees: bracket * (fine ? ROTATE_FINE : ROTATE_STEP) };
  }
  const command = (input.metaKey || input.ctrlKey) && !input.altKey;
  if (command && (input.key === "d" || input.key === "D")) return { type: "duplicate" };
  if (command && (input.key === "z" || input.key === "Z")) {
    return input.shiftKey ? { type: "redo" } : { type: "undo" };
  }
  if (command && (input.key === "y" || input.key === "Y")) return { type: "redo" };
  if (command && input.key === "0") return { type: "fit" };
  if (command && input.key === "1") return { type: "actual" };
  return null;
}

export function fitScale(canvasWidth: number, canvasHeight: number, viewWidth: number, viewHeight: number): number {
  if (canvasWidth <= 0 || canvasHeight <= 0 || viewWidth <= 0 || viewHeight <= 0) return 1;
  return Math.min(viewWidth / canvasWidth, viewHeight / canvasHeight);
}

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

/**
 * The editor preview is a second copy of the overlay page.
 * `editor=1` keeps that copy from becoming a second alert speaker.
 */
export function previewVolume(search: string, level: number): number {
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (new URLSearchParams(query).get("editor") === "1") return 0;
  return level;
}

/** Degrees wrapped into -180..180, matching the layout normalizer. */
export function wrapRotation(value: number): number {
  if (!Number.isFinite(value)) return 0;
  let degrees = value % 360;
  if (degrees > 180) degrees -= 360;
  else if (degrees < -180) degrees += 360;
  return Math.round(degrees * 100) / 100;
}

export function rotateTransform(current: WidgetTransform, degrees: number): WidgetTransform {
  return { ...current, rotation: wrapRotation(current.rotation + degrees) };
}

export function reorderZ(widgets: readonly StackRow[], id: string, move: ZMove): StackRow[] {
  const ordered = [...widgets].sort((a, b) => a.z - b.z || a.id.localeCompare(b.id));
  const index = ordered.findIndex((item) => item.id === id);
  if (index < 0) return ordered.map((item, place) => ({ id: item.id, z: place + 1 }));
  const next = ordered.slice();
  const [item] = next.splice(index, 1);
  if (!item) return ordered.map((row, place) => ({ id: row.id, z: place + 1 }));
  if (move === "front") next.push(item);
  else if (move === "back") next.unshift(item);
  else if (move === "forward") next.splice(Math.min(index + 1, next.length), 0, item);
  else next.splice(Math.max(0, index - 1), 0, item);
  return next.map((row, place) => ({ id: row.id, z: place + 1 }));
}

export function duplicatePlan(widget: { type: string; name: string; transform: WidgetTransform; z: number }):
  | { ok: false; message: string }
  | { ok: true; name: string; transform: WidgetTransform; z: number } {
  if (widget.type === "builtin.chat" || widget.type === "builtin.alerts" || widget.type === "builtin.speech" || widget.type === "builtin.shoutout") {
    return { ok: false, message: DUPLICATE_REFUSAL };
  }
  return {
    ok: true,
    name: `${widget.name} copy`.slice(0, 40),
    z: widget.z + 1,
    transform: {
      ...widget.transform,
      x: widget.transform.x + DUPLICATE_OFFSET,
      y: widget.transform.y + DUPLICATE_OFFSET,
    },
  };
}

/**
 * Scale every widget except alerts, which becomes the new full canvas.
 * A landscape/portrait change scales size by the geometric mean so the
 * shape stays, then every box is moved fully onto the new canvas.
 * Same-aspect sizes keep the per-axis scale, so a layout that already
 * lands on the canvas is left as that scale produced it.
 */
export function scaledTransform(
  widget: { type: string; transform: WidgetTransform },
  from: { width: number; height: number },
  to: { width: number; height: number },
): WidgetTransform {
  if (widget.type === "builtin.alerts") return { x: 0, y: 0, width: to.width, height: to.height, rotation: 0 };
  if (from.width <= 0 || from.height <= 0) return fitWidgetOnCanvas(widget.transform, to);
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const sizeScale = canvasAspectChanged(from, to) ? Math.sqrt(sx * sy) : null;
  return fitWidgetOnCanvas({
    x: Math.round(widget.transform.x * sx),
    y: Math.round(widget.transform.y * sy),
    width: Math.max(MIN_WIDGET_PX, Math.round(widget.transform.width * (sizeScale ?? sx))),
    height: Math.max(MIN_WIDGET_PX, Math.round(widget.transform.height * (sizeScale ?? sy))),
    rotation: widget.transform.rotation,
  }, to);
}

/** Keep pixel positions. A box that would hang off is moved onto the canvas. Alerts still fill it. */
export function keptPixels(
  widget: { type: string; transform: WidgetTransform },
  to: { width: number; height: number },
): WidgetTransform {
  if (widget.type === "builtin.alerts") return { x: 0, y: 0, width: to.width, height: to.height, rotation: 0 };
  return fitWidgetOnCanvas(widget.transform, to);
}

/**
 * Move a widget fully onto the canvas. A box bigger than the canvas shrinks
 * with its shape kept. A box that already fits is returned unchanged.
 */
export function fitWidgetOnCanvas(transform: WidgetTransform, canvas: { width: number; height: number }): WidgetTransform {
  const canvasWidth = Math.max(1, Math.round(canvas.width));
  const canvasHeight = Math.max(1, Math.round(canvas.height));
  let width = transform.width;
  let height = transform.height;
  if (width > canvasWidth || height > canvasHeight) {
    const scale = Math.min(canvasWidth / Math.max(width, 1), canvasHeight / Math.max(height, 1));
    width = Math.max(MIN_WIDGET_PX, Math.min(canvasWidth, Math.round(width * scale)));
    height = Math.max(MIN_WIDGET_PX, Math.min(canvasHeight, Math.round(height * scale)));
  }
  let x = transform.x;
  let y = transform.y;
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x + width > canvasWidth) x = canvasWidth - width;
  if (y + height > canvasHeight) y = canvasHeight - height;
  if (x === transform.x && y === transform.y && width === transform.width && height === transform.height) return { ...transform };
  return { x, y, width, height, rotation: transform.rotation };
}

/** True when the canvas shape changes enough to stretch a per-axis scale. 16:9 presets, including 854×480, stay false. */
export function canvasAspectChanged(from: { width: number; height: number }, to: { width: number; height: number }): boolean {
  if (from.height <= 0 || to.height <= 0 || from.width <= 0 || to.width <= 0) return false;
  const fromAspect = from.width / from.height;
  const toAspect = to.width / to.height;
  return Math.abs(fromAspect - toAspect) / fromAspect > 0.02;
}

/**
 * Change one layout's canvas. Shared widgets get an override on this layout
 * only, so the other layouts keep the shared position. Alerts are not stored:
 * every layout resolves them to its own full canvas.
 */
export function resizeLayoutCanvas(
  file: OverlayLayoutFile,
  layoutId: string,
  size: { width: number; height: number },
  mode: { fit: "scale" | "keep" } | { widgets: readonly { id: string; transform: WidgetTransform }[] },
): OverlayLayoutFile {
  const problem = canvasSizeProblem(size.width, size.height);
  if (problem) throw new Error(problem);
  const resolved = resolveLayout(file, layoutId);
  if (!resolved) throw new Error("That layout is not in this file.");
  const next = structuredClone(file);
  const layout = next.layouts.find((item) => item.id === layoutId);
  if (!layout) throw new Error("That layout is not in this file.");
  const from = { width: layout.width, height: layout.height };
  layout.width = size.width;
  layout.height = size.height;
  const explicit = "widgets" in mode ? new Map(mode.widgets.map((item) => [item.id, item.transform])) : null;
  const fit = "widgets" in mode ? "scale" : mode.fit;
  for (const widget of resolved.widgets) {
    if (widget.type === "builtin.alerts") continue;
    let transform: WidgetTransform | null = null;
    if (explicit) {
      const given = explicit.get(widget.id);
      if (!given) continue;
      transform = { ...given };
    } else if (fit === "keep") {
      transform = keptPixels(widget, size);
    } else {
      transform = scaledTransform(widget, from, size);
    }
    writeLayoutTransform(next, layout, widget.id, widget.shared, transform);
  }
  const normalized = normalizeOverlayLayout(next);
  if (!normalized.ok) throw new Error(normalized.message);
  return normalized.file;
}

function writeLayoutTransform(
  file: OverlayLayoutFile,
  layout: OverlayLayoutFile["layouts"][number],
  widgetId: string,
  shared: boolean,
  transform: WidgetTransform,
): void {
  if (shared) {
    const widget = file.sharedWidgets.find((item) => item.id === widgetId);
    if (!widget || widget.type === "builtin.alerts" || !layout.sharedIds.includes(widgetId)) return;
    const entry = { id: widgetId, transform };
    const index = layout.overrides.findIndex((item) => item.id === widgetId);
    if (index >= 0) layout.overrides[index] = entry;
    else layout.overrides.push(entry);
    return;
  }
  const local = layout.widgets.find((item) => item.id === widgetId);
  if (!local || local.type === "builtin.alerts") return;
  local.transform = transform;
}

export interface SnapTarget {
  transform: WidgetTransform;
  hidden: boolean;
}

export interface SnapResult {
  transform: WidgetTransform;
  guides: GuideLine[];
}

/**
 * Snap a drag or resize. A guide within 6 px wins. Otherwise the moving edge
 * snaps to the layout grid. Snap off leaves the box alone.
 * Locked widgets are included in `others` so they stay snap targets.
 */
export function snapBox(input: {
  box: WidgetTransform;
  mode: DragMode;
  others: readonly SnapTarget[];
  canvasWidth: number;
  canvasHeight: number;
  grid: number;
  snap: boolean;
  /** The axis a shift-drag is allowed to change. The other axis is left alone. */
  axisLock: "x" | "y" | null;
  /**
   * Axes the pointer moved. An axis that did not move can still meet a guide
   * within 6 px. It does not jump onto the grid.
   */
  axes?: { x: boolean; y: boolean };
}): SnapResult {
  if (!input.snap) return { transform: { ...input.box }, guides: [] };
  const vertical = guideLines("x", input);
  const horizontal = guideLines("y", input);
  let box = { ...input.box };
  const guides: GuideLine[] = [];
  if (movesX(input.mode) && input.axisLock !== "y") {
    const hit = snapEdge(box, input.mode, "x", vertical, input.grid, input.axes?.x !== false);
    box = hit.box;
    if (hit.guide !== null) guides.push({ axis: "x", at: hit.guide });
  }
  if (movesY(input.mode) && input.axisLock !== "x") {
    const hit = snapEdge(box, input.mode, "y", horizontal, input.grid, input.axes?.y !== false);
    box = hit.box;
    if (hit.guide !== null) guides.push({ axis: "y", at: hit.guide });
  }
  return { transform: box, guides };
}

function sameCanvas(left: CanvasSnapshot, right: CanvasSnapshot): boolean {
  if (left.width !== right.width || left.height !== right.height || left.widgets.length !== right.widgets.length) return false;
  return left.widgets.every((widget, index) => {
    const other = right.widgets[index];
    return !!other && widget.id === other.id && sameTransform(widget.transform, other.transform);
  });
}

function editChanged(edit: EditorEdit): boolean {
  if (edit.kind === "add" || edit.kind === "delete") return true;
  if (edit.kind === "settings") return JSON.stringify(edit.before) !== JSON.stringify(edit.after);
  if (edit.kind === "canvas") return !sameCanvas(edit.before, edit.after);
  if (edit.kind === "presence") return edit.before.locked !== edit.after.locked || edit.before.hidden !== edit.after.hidden;
  if (edit.kind === "stack") {
    if (edit.before.length !== edit.after.length) return true;
    return edit.before.some((row, index) => row.id !== edit.after[index]?.id || row.z !== edit.after[index]?.z);
  }
  return !sameTransform(edit.before, edit.after);
}

function guideLines(axis: "x" | "y", input: { others: readonly SnapTarget[]; canvasWidth: number; canvasHeight: number }): number[] {
  if (axis === "x") {
    const lines = [0, input.canvasWidth / 2, input.canvasWidth];
    for (const other of input.others) {
      if (other.hidden) continue;
      const box = other.transform;
      lines.push(box.x, box.x + box.width / 2, box.x + box.width);
    }
    return lines;
  }
  const lines = [0, input.canvasHeight / 2, input.canvasHeight];
  for (const other of input.others) {
    if (other.hidden) continue;
    const box = other.transform;
    lines.push(box.y, box.y + box.height / 2, box.y + box.height);
  }
  return lines;
}

function movesX(mode: DragMode): boolean {
  return mode === "move" || mode === "e" || mode === "w" || mode === "ne" || mode === "nw" || mode === "se" || mode === "sw";
}

function movesY(mode: DragMode): boolean {
  return mode === "move" || mode === "n" || mode === "s" || mode === "ne" || mode === "nw" || mode === "se" || mode === "sw";
}

function snapEdge(
  box: WidgetTransform,
  mode: DragMode,
  axis: "x" | "y",
  lines: readonly number[],
  grid: number,
  allowGrid: boolean,
): { box: WidgetTransform; guide: number | null } {
  const points = edgePoints(box, mode, axis);
  let best: { shift: number; at: number; dist: number } | null = null;
  for (const point of points) {
    for (const at of lines) {
      const shift = at - point;
      const dist = Math.abs(shift);
      if (dist <= SNAP_PX && (!best || dist < best.dist)) best = { shift, at, dist };
    }
  }
  if (best) return { box: applyShift(box, mode, axis, best.shift), guide: best.at };
  const edge = points[0];
  if (!allowGrid || edge === undefined || grid <= 1) return { box, guide: null };
  const snapped = Math.round(edge / grid) * grid;
  return { box: applyShift(box, mode, axis, snapped - edge), guide: null };
}

function edgePoints(box: WidgetTransform, mode: DragMode, axis: "x" | "y"): number[] {
  if (axis === "x") {
    const left = box.x;
    const right = box.x + box.width;
    const center = box.x + box.width / 2;
    if (mode === "move") return [left, center, right];
    if (mode === "w" || mode === "nw" || mode === "sw") return [left];
    return [right];
  }
  const top = box.y;
  const bottom = box.y + box.height;
  const center = box.y + box.height / 2;
  if (mode === "move") return [top, center, bottom];
  if (mode === "n" || mode === "nw" || mode === "ne") return [top];
  return [bottom];
}

function applyShift(box: WidgetTransform, mode: DragMode, axis: "x" | "y", shift: number): WidgetTransform {
  if (shift === 0) return box;
  if (axis === "x") {
    if (mode === "move") return { ...box, x: Math.round(box.x + shift) };
    if (mode === "w" || mode === "nw" || mode === "sw") {
      const width = box.width - shift;
      if (width < MIN_WIDGET_PX) return box;
      return { ...box, x: Math.round(box.x + shift), width: Math.round(width) };
    }
    const width = box.width + shift;
    if (width < MIN_WIDGET_PX) return box;
    return { ...box, width: Math.round(width) };
  }
  if (mode === "move") return { ...box, y: Math.round(box.y + shift) };
  if (mode === "n" || mode === "nw" || mode === "ne") {
    const height = box.height - shift;
    if (height < MIN_WIDGET_PX) return box;
    return { ...box, y: Math.round(box.y + shift), height: Math.round(height) };
  }
  const height = box.height + shift;
  if (height < MIN_WIDGET_PX) return box;
  return { ...box, height: Math.round(height) };
}
