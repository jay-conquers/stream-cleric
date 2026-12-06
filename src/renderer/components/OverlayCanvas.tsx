import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { ResolvedLayout, ResolvedWidget, WidgetTransform } from "../../shared/overlay-layout";
import {
  NUDGE_HINT,
  canMoveWidget,
  clampZoom,
  commitNumber,
  emptyHistory,
  fitScale,
  layerOrder,
  nudgeTransform,
  overlayKeyAction,
  pointerDelta,
  dragTransform,
  recordEdit,
  redoEdit,
  resizeTransform,
  sameTransform,
  undoEdit,
  widgetLabel,
  type EditorHistory,
  type NumberField,
  type ResizeHandle,
} from "../../shared/overlay-editor";

const HANDLES: { id: ResizeHandle; label: string }[] = [
  { id: "nw", label: "Resize from the top left" },
  { id: "n", label: "Resize from the top" },
  { id: "ne", label: "Resize from the top right" },
  { id: "e", label: "Resize from the right" },
  { id: "se", label: "Resize from the bottom right" },
  { id: "s", label: "Resize from the bottom" },
  { id: "sw", label: "Resize from the bottom left" },
  { id: "w", label: "Resize from the left" },
];

export function OverlayCanvas({
  layout,
  previewUrl,
  liveDrag,
  onLiveDrag,
  initialSelectedId = null,
  onCommit,
  onPreview,
  onSettle,
}: {
  layout: ResolvedLayout;
  previewUrl: string;
  liveDrag: boolean;
  onLiveDrag: (value: boolean) => void;
  initialSelectedId?: string | null;
  onCommit: (widgetId: string, transform: WidgetTransform) => Promise<void>;
  onPreview: (widgetId: string, transform: WidgetTransform) => void;
  onSettle: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [draft, setDraft] = useState<WidgetTransform | null>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [view, setView] = useState({ width: 0, height: 0 });
  const [history, setHistory] = useState<EditorHistory>(emptyHistory());
  const [fields, setFields] = useState<Record<NumberField, string>>({ x: "", y: "", width: "", height: "" });
  const historyRef = useRef(history);
  const scaleRef = useRef(1);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const layoutId = useRef(layout.id);

  const scale = zoom === "fit"
    ? fitScale(layout.width, layout.height, view.width, view.height || 360)
    : clampZoom(zoom);
  scaleRef.current = view.width > 0 || zoom !== "fit" ? scale : fitScale(layout.width, layout.height, 640, 360);
  const shownScale = scaleRef.current;

  const selected = layout.widgets.find((widget) => widget.id === selectedId) ?? null;
  const shown = draft ?? selected?.transform ?? null;
  const movable = selected ? canMoveWidget(selected) : false;

  useEffect(() => {
    if (layoutId.current === layout.id) return;
    layoutId.current = layout.id;
    historyRef.current = emptyHistory();
    setHistory(emptyHistory());
    setSelectedId(null);
    setDraft(null);
  }, [layout.id]);

  useEffect(() => () => stopDrag.current?.(), []);

  useEffect(() => {
    const node = stageRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      setView({ width: box.width, height: box.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!shown) return;
    setFields({
      x: String(shown.x),
      y: String(shown.y),
      width: String(shown.width),
      height: String(shown.height),
    });
  }, [shown]);

  function remember(next: EditorHistory): void {
    historyRef.current = next;
    setHistory(next);
  }

  async function commitChange(widgetId: string, before: WidgetTransform, after: WidgetTransform): Promise<void> {
    if (sameTransform(before, after)) return;
    try {
      await onCommit(widgetId, after);
      remember(recordEdit(historyRef.current, { widgetId, before, after }));
    } catch {
      // The saved layout is unchanged. The box snaps back to it.
    }
  }

  async function runUndo(): Promise<void> {
    const previous = historyRef.current;
    const result = undoEdit(previous);
    if (!result.edit) return;
    remember(result.history);
    try {
      await onCommit(result.edit.widgetId, result.edit.before);
    } catch {
      remember(previous);
    }
  }

  async function runRedo(): Promise<void> {
    const previous = historyRef.current;
    const result = redoEdit(previous);
    if (!result.edit) return;
    remember(result.history);
    try {
      await onCommit(result.edit.widgetId, result.edit.after);
    } catch {
      remember(previous);
    }
  }

  function onKeyDown(event: ReactKeyboardEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select")) return;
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
    if (!widget || !canMoveWidget(widget)) return;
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
      const next = mode === "move"
        ? dragTransform(start, delta.dx, delta.dy, ev.shiftKey, false)
        : resizeTransform(start, mode, delta.dx, delta.dy, false);
      latest = next;
      if (!sameTransform(start, next)) moved = true;
      setDraft(next);
      if (moved) onPreview(widget.id, next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      stopDrag.current = null;
      setDraft(null);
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

  function commitField(field: NumberField): void {
    if (!selected) return;
    const next = commitNumber(selected.transform, field, fields[field], !movable);
    if (!next) {
      setFields({
        x: String(selected.transform.x),
        y: String(selected.transform.y),
        width: String(selected.transform.width),
        height: String(selected.transform.height),
      });
      return;
    }
    void commitChange(selected.id, selected.transform, next);
  }

  const percent = Math.round(shownScale * 100);

  return (
    <div className="layout-editor" onKeyDown={onKeyDown}>
      <div className="layout-toolbar">
        <button type="button" className="ghost" onClick={() => setZoom("fit")}>Fit</button>
        <button type="button" className="ghost" onClick={() => setZoom(1)}>100%</button>
        <label className="layout-zoom">
          Zoom
          <input
            type="range"
            min={25}
            max={200}
            step={1}
            value={Math.min(200, Math.max(25, percent))}
            aria-valuetext={`${percent}%`}
            onChange={(event) => setZoom(clampZoom(Number(event.target.value) / 100))}
          />
        </label>
        <label className="layout-live">
          <input
            type="checkbox"
            data-testid="live-drag"
            checked={liveDrag}
            onChange={(event) => onLiveDrag(event.target.checked)}
          />
          Update the stream while dragging
        </label>
        <button type="button" className="ghost" disabled={history.undo.length === 0} onClick={() => void runUndo()}>Undo</button>
        <button type="button" className="ghost" disabled={history.redo.length === 0} onClick={() => void runRedo()}>Redo</button>
      </div>
      <div className="layout-stage" ref={stageRef}>
        <div className="layout-scaled" style={{ width: layout.width * shownScale, height: layout.height * shownScale }}>
          <iframe
            title="Overlay preview"
            src={previewUrl}
            style={{
              width: layout.width,
              height: layout.height,
              transform: `scale(${shownScale})`,
              transformOrigin: "0 0",
            }}
          />
          <div
            ref={canvasRef}
            role="application"
            aria-label="Overlay canvas"
            tabIndex={0}
            className="layout-canvas"
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) setSelectedId(null);
            }}
          >
            {layout.widgets.map((widget) => {
              const box = widget.id === selectedId && draft ? draft : widget.transform;
              const active = widget.id === selectedId;
              return (
                <div
                  key={widget.id}
                  className={active ? "layout-widget selected" : "layout-widget"}
                  aria-label={widgetLabel(widget)}
                  style={{
                    left: box.x * shownScale,
                    top: box.y * shownScale,
                    width: box.width * shownScale,
                    height: box.height * shownScale,
                    zIndex: active ? 1000 : widget.z,
                  }}
                  onPointerDown={(event) => beginDrag(event, widget, "move")}
                >
                  {active && canMoveWidget(widget) ? HANDLES.map((handle) => (
                    <button
                      key={handle.id}
                      type="button"
                      className={`layout-handle layout-handle-${handle.id}`}
                      data-testid={`resize-${handle.id}`}
                      aria-label={handle.label}
                      onPointerDown={(event) => beginDrag(event, widget, handle.id)}
                    />
                  )) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {selected && shown ? (
        <div className="layout-fields">
          {(["x", "y", "width", "height"] as const).map((field) => (
            <label key={field}>
              {field === "x" ? "X" : field === "y" ? "Y" : field === "width" ? "Width" : "Height"}
              <input
                type="number"
                value={fields[field]}
                readOnly={!movable}
                onChange={(event) => setFields((current) => ({ ...current, [field]: event.target.value }))}
                onBlur={() => commitField(field)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
            </label>
          ))}
        </div>
      ) : (
        <p className="form-note">Select a widget on the canvas or in the layer list.</p>
      )}
      <div className="layout-layers" role="listbox" aria-label="Layers">
        {layerOrder(layout.widgets).map((widget) => (
          <button
            key={widget.id}
            type="button"
            role="option"
            aria-selected={widget.id === selectedId}
            aria-label={widgetLabel(widget)}
            className={widget.id === selectedId ? "text-button on" : "text-button"}
            onClick={() => setSelectedId(widget.id)}
          >
            {widget.name}
          </button>
        ))}
      </div>
      <p className="form-note">{NUDGE_HINT} Undo keeps the last 20 moves on this layout.</p>
    </div>
  );
}
