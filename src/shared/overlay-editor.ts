/**
 * Editor math for the overlay canvas.
 * Positions stay in stream pixels. The desk scales them for the preview.
 * This file does not read the layout file and does not import Node.
 */

import type { ResolvedWidget, WidgetTransform } from "./overlay-layout";

export const LIVE_DRAG_DEFAULT = false;
export const UNDO_LIMIT = 20;
export const NUDGE_PX = 1;
export const NUDGE_SHIFT_PX = 10;
export const MIN_WIDGET_PX = 16;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;

export const NUDGE_HINT = "Arrow keys move the selection 1 px. Shift moves 10 px.";

export type NudgeDirection = "left" | "right" | "up" | "down";
export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export type NumberField = "x" | "y" | "width" | "height";

export interface EditorHistory {
  undo: EditorEdit[];
  redo: EditorEdit[];
}

export interface EditorEdit {
  widgetId: string;
  before: WidgetTransform;
  after: WidgetTransform;
}

export type OverlayKeyAction =
  | { type: "nudge"; direction: NudgeDirection; shift: boolean }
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
  const next = { ...current, [field]: Math.round(value) };
  if (field === "width" || field === "height") next[field] = Math.max(MIN_WIDGET_PX, next[field]);
  return sameTransform(current, next) ? null : next;
}

export function recordEdit(history: EditorHistory, edit: EditorEdit): EditorHistory {
  if (sameTransform(edit.before, edit.after)) return history;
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
  const command = (input.metaKey || input.ctrlKey) && !input.altKey;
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
