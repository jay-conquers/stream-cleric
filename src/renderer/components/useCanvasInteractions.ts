import { useEffect, useRef, useState, type ChangeEvent as ReactChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  INSPECTOR_FIELDS,
  INSPECTOR_STEP_MS,
  canMoveWidget,
  commitNumber,
  dragTransform,
  inspectorFieldText,
  nudgeTransform,
  overlayKeyAction,
  pointerDelta,
  resizeTransform,
  rotateTransform,
  sameTransform,
  snapBox,
  stepNumberText,
  syncInspectorFields,
  type GuideLine,
  type NumberField,
  type ResizeHandle,
} from "../../shared/overlay-editor";
import type { ResolvedLayout, ResolvedWidget, WidgetTransform } from "../../shared/overlay-layout";
import { isLibraryWidget } from "../../shared/overlay-widgets";

const TYPED_INPUTS = new Set([
  "insertText",
  "insertCompositionText",
  "insertFromPaste",
  "insertFromDrop",
  "insertFromYank",
  "deleteContentBackward",
  "deleteContentForward",
  "deleteByCut",
  "deleteByDrag",
  "historyUndo",
  "historyRedo",
]);

function typedInspectorInput(event: ReactChangeEvent<HTMLInputElement>): boolean {
  const native = event.nativeEvent;
  if (!("inputType" in native)) return false;
  return TYPED_INPUTS.has(String((native as InputEvent).inputType));
}

export interface CanvasInteractions {
  draft: WidgetTransform | null;
  setDraft: (next: WidgetTransform | null) => void;
  guides: GuideLine[];
  shown: WidgetTransform | null;
  fields: Record<NumberField, string>;
  fieldNodes: { current: Partial<Record<NumberField, HTMLInputElement | null>> };
  beginDrag: (event: ReactPointerEvent, widget: ResolvedWidget, mode: "move" | ResizeHandle) => void;
  onKeyDown: (event: ReactKeyboardEvent) => void;
  commitField: (field: NumberField, raw: string) => void;
  changeField: (field: NumberField, event: ReactChangeEvent<HTMLInputElement>) => void;
  keyField: (field: NumberField, event: ReactKeyboardEvent<HTMLInputElement>) => void;
}

/**
 * The overlay canvas's direct-manipulation logic: pointer drags with
 * snapping and guides, the canvas keyboard shortcuts, and the inspector
 * number fields with their debounced commits. OverlayCanvas keeps the
 * layout, history, and rendering; this hook owns how a gesture or a key
 * press turns into a transform.
 */
export function useCanvasInteractions({
  layout,
  selected,
  selectedId,
  scale,
  canvasRef,
  setSelectedId,
  setZoom,
  commitChange,
  runUndo,
  runRedo,
  removeLibraryWidget,
  onPreview,
  onSettle,
  onDuplicate,
}: {
  layout: ResolvedLayout;
  selected: ResolvedWidget | null;
  selectedId: string | null;
  /** The effective on-screen scale, kept in a ref for pointer math. */
  scale: number;
  canvasRef: { current: HTMLDivElement | null };
  setSelectedId: (id: string | null) => void;
  setZoom: (zoom: number | "fit") => void;
  commitChange: (widgetId: string, before: WidgetTransform, after: WidgetTransform) => Promise<boolean>;
  runUndo: () => Promise<void>;
  runRedo: () => Promise<void>;
  removeLibraryWidget: (widget: ResolvedWidget) => Promise<void>;
  onPreview: (widgetId: string, transform: WidgetTransform) => void;
  onSettle: () => void;
  onDuplicate: (widgetId: string) => Promise<void>;
}): CanvasInteractions {
  const [draft, setDraft] = useState<WidgetTransform | null>(null);
  const [guides, setGuides] = useState<GuideLine[]>([]);
  const [fields, setFields] = useState<Record<NumberField, string>>({ x: "", y: "", width: "", height: "", rotation: "" });
  const dirtyFields = useRef<Set<NumberField>>(new Set());
  const pendingFields = useRef<Partial<Record<NumberField, number>>>({});
  const fieldNodes = useRef<Partial<Record<NumberField, HTMLInputElement | null>>>({});
  const commitTimers = useRef<Partial<Record<NumberField, number>>>({});
  const trackedSelection = useRef(selectedId);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const scaleRef = useRef(1);
  scaleRef.current = scale;
  const stopDrag = useRef<(() => void) | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const shown = draft ?? selected?.transform ?? null;
  const shownKey = shown ? `${shown.x}\n${shown.y}\n${shown.width}\n${shown.height}\n${shown.rotation}` : "";

  useEffect(() => () => stopDrag.current?.(), []);

  useEffect(() => () => {
    for (const timer of Object.values(commitTimers.current)) {
      if (timer) window.clearTimeout(timer);
    }
  }, []);

  // Sync from the numbers. A poll replaces the transform object without changing them.
  useEffect(() => {
    if (!shown) return;
    if (trackedSelection.current !== selectedId) {
      trackedSelection.current = selectedId;
      dirtyFields.current.clear();
      pendingFields.current = {};
      for (const timer of Object.values(commitTimers.current)) {
        if (timer) window.clearTimeout(timer);
      }
      commitTimers.current = {};
      setFields(inspectorFieldText(shown));
      return;
    }
    const blocked = new Set<NumberField>();
    for (const field of INSPECTOR_FIELDS) {
      const node = fieldNodes.current[field];
      if (node && document.activeElement === node) blocked.add(field);
      const waiting = pendingFields.current[field];
      if (waiting !== undefined) {
        if (waiting === shown[field]) delete pendingFields.current[field];
        else blocked.add(field);
      }
      if (dirtyFields.current.has(field)) blocked.add(field);
    }
    setFields((current) => syncInspectorFields(current, shown, blocked));
  }, [shownKey, selectedId]);

  function onKeyDown(event: ReactKeyboardEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select, button")) return;
    if ((event.key === "Delete" || event.key === "Backspace") && selected && (isLibraryWidget(selected.type) || selected.packageId)) {
      event.preventDefault();
      void removeLibraryWidget(selected);
      return;
    }
    const action = overlayKeyAction(event);
    if (!action) return;
    event.preventDefault();
    if (action.type === "clear") {
      setSelectedId(null);
      return;
    }
    if (action.type === "fit") {
      setZoom("fit");
      return;
    }
    if (action.type === "actual") {
      setZoom(1);
      return;
    }
    if (action.type === "undo") {
      void runUndo();
      return;
    }
    if (action.type === "redo") {
      void runRedo();
      return;
    }
    const widget = layout.widgets.find((item) => item.id === selectedId);
    if (action.type === "duplicate") {
      if (widget) void onDuplicate(widget.id);
      return;
    }
    if (!widget || !canMoveWidget(widget)) return;
    if (action.type === "rotate") {
      const next = rotateTransform(widget.transform, action.degrees);
      void commitChange(widget.id, widget.transform, next);
      return;
    }
    const next = nudgeTransform(widget.transform, action.direction, action.shift);
    void commitChange(widget.id, widget.transform, next);
  }

  function beginDrag(event: ReactPointerEvent, widget: ResolvedWidget, mode: "move" | ResizeHandle): void {
    canvasRef.current?.focus();
    setSelectedId(widget.id);
    if (!canMoveWidget(widget)) return;
    event.preventDefault();
    event.stopPropagation();
    const start = widget.transform;
    const origin = { x: event.clientX, y: event.clientY };
    let latest = start;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const delta = pointerDelta(origin, { x: ev.clientX, y: ev.clientY }, scaleRef.current);
      const raw = mode === "move"
        ? dragTransform(start, delta.dx, delta.dy, ev.shiftKey, false)
        : resizeTransform(start, mode, delta.dx, delta.dy, false);
      if (sameTransform(raw, start)) {
        latest = start;
        setDraft(start);
        setGuides([]);
        return;
      }
      const current = layoutRef.current;
      const axisLock = mode === "move" && ev.shiftKey ? (raw.y === start.y ? "x" : "y") : null;
      const snapped = snapBox({
        box: raw,
        mode,
        others: current.widgets.filter((item) => item.id !== widget.id).map((item) => ({
          transform: item.transform,
          hidden: item.hidden,
        })),
        canvasWidth: current.width,
        canvasHeight: current.height,
        grid: current.grid,
        snap: current.snap,
        axisLock,
        axes: mode === "move"
          ? { x: raw.x !== start.x, y: raw.y !== start.y }
          : undefined,
      });
      latest = snapped.transform;
      moved = true;
      setDraft(snapped.transform);
      setGuides(current.guides ? snapped.guides : []);
      onPreview(widget.id, snapped.transform);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      stopDrag.current = null;
      setDraft(null);
      setGuides([]);
      if (moved && !sameTransform(start, latest)) void commitChange(widget.id, start, latest);
      else if (moved) onSettle();
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    stopDrag.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function commitField(field: NumberField, raw: string): void {
    const timer = commitTimers.current[field];
    if (timer) window.clearTimeout(timer);
    delete commitTimers.current[field];
    const widget = selectedRef.current;
    if (!widget) return;
    const base = widget.transform;
    const next = commitNumber(base, field, raw, !canMoveWidget(widget));
    if (!next) {
      dirtyFields.current.delete(field);
      const fallback = pendingFields.current[field] ?? base[field];
      setFields((current) => ({ ...current, [field]: String(fallback) }));
      return;
    }
    dirtyFields.current.delete(field);
    if (pendingFields.current[field] === next[field]) {
      setFields((current) => ({ ...current, [field]: String(next[field]) }));
      return;
    }
    pendingFields.current[field] = next[field];
    setFields((current) => ({ ...current, [field]: String(next[field]) }));
    void commitChange(widget.id, base, next).then((saved) => {
      if (saved || pendingFields.current[field] !== next[field]) return;
      delete pendingFields.current[field];
      dirtyFields.current.delete(field);
      const current = selectedRef.current;
      if (!current || current.id !== widget.id) return;
      setFields((existing) => ({ ...existing, [field]: String(current.transform[field]) }));
    });
  }

  function changeField(field: NumberField, event: ReactChangeEvent<HTMLInputElement>): void {
    const value = event.target.value;
    dirtyFields.current.add(field);
    setFields((current) => ({ ...current, [field]: value }));
    if (typedInspectorInput(event)) return;
    const existing = commitTimers.current[field];
    if (existing) window.clearTimeout(existing);
    commitTimers.current[field] = window.setTimeout(() => {
      delete commitTimers.current[field];
      commitField(field, value);
    }, INSPECTOR_STEP_MS);
  }

  function keyField(field: NumberField, event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const step = Number(event.currentTarget.step);
    const next = stepNumberText(event.currentTarget.value, event.key === "ArrowUp" ? 1 : -1, step);
    if (next == null) return;
    commitField(field, next);
  }

  return { draft, setDraft, guides, shown, fields, fieldNodes, beginDrag, onKeyDown, commitField, changeField, keyField };
}
