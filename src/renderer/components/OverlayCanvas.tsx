import { useEffect, useRef, useState, type ChangeEvent as ReactChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { LiveValueKey } from "../../shared/live-snapshot";
import type { OverlayCanvasPatch, ResolvedLayout, ResolvedWidget, WidgetTransform } from "../../shared/overlay-layout";
import { canvasSizeProblem, MAX_WIDGETS, readCanvasSize } from "../../shared/overlay-layout";
import { LIBRARY_WIDGET_TYPES, isLibraryWidget, libraryWidgetName } from "../../shared/overlay-widgets";
import type { FontChoice } from "./FontPicker";
import { PREVIEW_TEST_KINDS, previewTestLabel } from "../../shared/overlay-preview";
import { OverlayWidgetSettings } from "./OverlayWidgetSettings";
import { OverlayPackageSettings } from "./OverlayPackageSettings";
import { compareSemver, type InstalledPackageSummary } from "../../shared/widget-package";
import type { RegistryUpdate } from "../../shared/widget-registry";
import {
  NUDGE_HINT,
  ROTATE_HINT,
  CANVAS_RESOLUTIONS,
  CUSTOM_RESOLUTION,
  canMoveWidget,
  canvasSnapshot,
  clampZoom,
  commitNumber,
  emptyHistory,
  fitScale,
  resolutionChoice,
  INSPECTOR_FIELDS,
  INSPECTOR_STEP_MS,
  inspectorFieldText,
  layerOrder,
  nudgeTransform,
  overlayKeyAction,
  pointerDelta,
  dragTransform,
  recordEdit,
  redoEdit,
  reorderZ,
  resizeTransform,
  rotateTransform,
  sameTransform,
  snapBox,
  stepNumberText,
  syncInspectorFields,
  undoEdit,
  widgetLabel,
  type EditorHistory,
  type NumberField,
  type ResizeHandle,
  type StackRow,
  type ZMove,
  type GuideLine,
} from "../../shared/overlay-editor";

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

export function creditLine(item: { name?: string; author: string; license: string; attribution: string }): string {
  const name = item.name ? `${item.name}. ` : "";
  return `${name}${item.author || "No author"}. ${item.license || "No license declared"}. ${item.attribution || "No attribution"}`;
}

export function newestPackages(packages: readonly InstalledPackageSummary[]): InstalledPackageSummary[] {
  const best = new Map<string, InstalledPackageSummary>();
  for (const item of packages) {
    const current = best.get(item.id);
    if (!current || compareSemver(item.version, current.version) > 0) best.set(item.id, item);
  }
  return [...best.values()];
}

export function OverlayCanvas({
  layout,
  previewUrl,
  liveDrag,
  onLiveDrag,
  initialSelectedId = null,
  onCommit,
  onPreview,
  onSettle,
  onPresence,
  onStack,
  onCanvas,
  onDuplicate,
  onUseEverywhere,
  onAdd,
  onRemove,
  onRestore,
  liveValues,
  onSettings,
  onGoalReset,
  onTimer,
  onPickMedia,
  onPreviewTest,
  onPreviewAudio,
  onWidgetButton,
  widgetLogs = [],
  packages = [],
  onAddPackage,
  onImportFile,
  onImportFolder,
  onImportUrl,
  onExportLayout,
  onExportWidget,
  registryUpdates = [],
  registryNotice = "",
  onCheckRegistries,
  onReviewUpdate,
  fonts,
  onOpenAlerts,
  selectType = null,
  selectToken = 0,
}: {
  layout: ResolvedLayout;
  previewUrl: string;
  liveDrag: boolean;
  onLiveDrag: (value: boolean) => void;
  initialSelectedId?: string | null;
  onCommit: (widgetId: string, transform: WidgetTransform) => Promise<void>;
  onPreview: (widgetId: string, transform: WidgetTransform) => void;
  onSettle: () => void;
  onPresence: (widgetId: string, patch: { locked?: boolean; hidden?: boolean }) => Promise<void>;
  onStack: (order: StackRow[]) => Promise<void>;
  onCanvas: (patch: OverlayCanvasPatch) => Promise<ResolvedLayout | null | void>;
  onDuplicate: (widgetId: string) => Promise<void>;
  onUseEverywhere: (widgetId: string) => Promise<void>;
  onAdd?: (type: string) => Promise<ResolvedWidget | null>;
  onRemove?: (widgetId: string) => Promise<void>;
  onRestore?: (widget: ResolvedWidget) => Promise<void>;
  liveValues?: Partial<Record<LiveValueKey, string>>;
  onSettings?: (widgetId: string, settings: Record<string, unknown>) => Promise<Record<string, unknown> | void>;
  onGoalReset?: (widgetId: string) => Promise<void>;
  onTimer?: (widgetId: string, command: "start" | "pause" | "reset") => Promise<void>;
  onPickMedia?: (kind: "image" | "video" | "sound") => Promise<string | null>;
  onPreviewTest?: (kind: string, onStream: boolean) => Promise<void>;
  onPreviewAudio?: (on: boolean) => void;
  onWidgetButton?: (widgetId: string, fieldId: string) => void;
  widgetLogs?: readonly { id: string; level: string; message: string }[];
  packages?: readonly InstalledPackageSummary[];
  onAddPackage?: (packageId: string, version: string) => Promise<ResolvedWidget | null>;
  onImportFile?: () => Promise<void>;
  onImportFolder?: () => Promise<void>;
  onExportLayout?: () => Promise<void>;
  onExportWidget?: (widgetId: string) => Promise<void>;
  onImportUrl?: (url: string, sha256: string) => Promise<void>;
  registryUpdates?: readonly RegistryUpdate[];
  registryNotice?: string;
  onCheckRegistries?: () => Promise<void>;
  onReviewUpdate?: (packageId: string) => Promise<void>;
  fonts?: readonly FontChoice[];
  onOpenAlerts?: () => void;
  /** Select the first widget of this type when `selectToken` changes. */
  selectType?: string | null;
  selectToken?: number;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [seenSelect, setSeenSelect] = useState(0);
  if (selectType && selectToken !== seenSelect) {
    setSeenSelect(selectToken);
    const match = layout.widgets.find((widget) => widget.type === selectType);
    if (match) setSelectedId(match.id);
  }
  const [previewOnStream, setPreviewOnStream] = useState(false);
  const [previewSounds, setPreviewSounds] = useState(false);
  const [draft, setDraft] = useState<WidgetTransform | null>(null);
  const [guides, setGuides] = useState<GuideLine[]>([]);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [view, setView] = useState({ width: 0, height: 0 });
  const [history, setHistory] = useState<EditorHistory>(emptyHistory());
  const [fields, setFields] = useState<Record<NumberField, string>>({ x: "", y: "", width: "", height: "", rotation: "" });
  const dirtyFields = useRef<Set<NumberField>>(new Set());
  const pendingFields = useRef<Partial<Record<NumberField, number>>>({});
  const fieldNodes = useRef<Partial<Record<NumberField, HTMLInputElement | null>>>({});
  const commitTimers = useRef<Partial<Record<NumberField, number>>>({});
  const trackedSelection = useRef(initialSelectedId);
  const [packageUrl, setPackageUrl] = useState("");
  const [packageHash, setPackageHash] = useState("");
  const [customOpen, setCustomOpen] = useState(() => resolutionChoice(layout.width, layout.height) === CUSTOM_RESOLUTION);
  const [customWidth, setCustomWidth] = useState(() => String(layout.width));
  const [customHeight, setCustomHeight] = useState(() => String(layout.height));
  const [customError, setCustomError] = useState("");
  const [pendingSize, setPendingSize] = useState<{ width: number; height: number } | null>(null);
  const canvasKey = `${layout.id}:${layout.width}x${layout.height}`;
  const [canvasKeySeen, setCanvasKeySeen] = useState(canvasKey);
  if (canvasKey !== canvasKeySeen) {
    setCanvasKeySeen(canvasKey);
    setCustomOpen(resolutionChoice(layout.width, layout.height) === CUSTOM_RESOLUTION);
    setCustomWidth(String(layout.width));
    setCustomHeight(String(layout.height));
    setCustomError("");
    setPendingSize(null);
  }
  const historyRef = useRef(history);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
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
  const shownKey = shown ? `${shown.x}\n${shown.y}\n${shown.width}\n${shown.height}\n${shown.rotation}` : "";
  const movable = selected ? canMoveWidget(selected) : false;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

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
    const observer = new ResizeObserver(() => {
      // Stage padding holds the handles that sit on the canvas edge.
      const pad = 28;
      setView({
        width: Math.max(1, node.clientWidth - pad),
        height: Math.max(1, node.clientHeight - pad),
      });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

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

  function remember(next: EditorHistory): void {
    historyRef.current = next;
    setHistory(next);
  }

  async function commitChange(widgetId: string, before: WidgetTransform, after: WidgetTransform): Promise<boolean> {
    if (sameTransform(before, after)) return true;
    try {
      await onCommit(widgetId, after);
      remember(recordEdit(historyRef.current, { kind: "transform", widgetId, before, after }));
      return true;
    } catch {
      // The saved layout is unchanged. The box snaps back to it.
      return false;
    }
  }

  async function runUndo(): Promise<void> {
    const previous = historyRef.current;
    const result = undoEdit(previous);
    if (!result.edit) return;
    remember(result.history);
    try {
      await applyEdit(result.edit, "before");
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
      await applyEdit(result.edit, "after");
    } catch {
      remember(previous);
    }
  }

  async function applyEdit(edit: EditorHistory["undo"][number], side: "before" | "after"): Promise<void> {
    if (edit.kind === "presence") {
      await onPresence(edit.widgetId, side === "before" ? edit.before : edit.after);
      return;
    }
    if (edit.kind === "stack") {
      await onStack(side === "before" ? edit.before : edit.after);
      return;
    }
    if (edit.kind === "add") {
      if (side === "before") await requireRemove(edit.widget.id);
      else await requireRestore(edit.widget);
      return;
    }
    if (edit.kind === "delete") {
      if (side === "before") await requireRestore(edit.widget);
      else await requireRemove(edit.widget.id);
      return;
    }
    if (edit.kind === "settings") {
      if (!onSettings) throw new Error("Those settings could not be saved.");
      await onSettings(edit.widgetId, side === "before" ? edit.before : edit.after);
      return;
    }
    if (edit.kind === "canvas") {
      const state = side === "before" ? edit.before : edit.after;
      const saved = await onCanvas({ width: state.width, height: state.height, widgets: state.widgets });
      if (!saved) throw new Error("Could not change the resolution.");
      return;
    }
    await onCommit(edit.widgetId, side === "before" ? edit.before : edit.after);
  }

  function requireRemove(widgetId: string): Promise<void> {
    if (!onRemove) return Promise.reject(new Error("That widget is not on this layout."));
    return onRemove(widgetId);
  }

  function requireRestore(widget: ResolvedWidget): Promise<void> {
    if (!onRestore) return Promise.reject(new Error("That widget is not on this layout."));
    return onRestore(widget);
  }

  async function addPackageWidget(item: InstalledPackageSummary): Promise<void> {
    if (!onAddPackage || layout.widgets.length >= MAX_WIDGETS) return;
    const created = await onAddPackage(item.id, item.version);
    if (!created) return;
    setSelectedId(created.id);
    remember(recordEdit(historyRef.current, { kind: "add", widget: created }));
  }

  async function addLibraryWidget(type: string): Promise<void> {
    if (!onAdd || layout.widgets.length >= MAX_WIDGETS) return;
    const created = await onAdd(type);
    if (!created) return;
    setSelectedId(created.id);
    remember(recordEdit(historyRef.current, { kind: "add", widget: created }));
  }

  async function removeLibraryWidget(widget: ResolvedWidget): Promise<void> {
    if (!onRemove || (!isLibraryWidget(widget.type) && !widget.packageId)) return;
    await onRemove(widget.id);
    if (selectedId === widget.id) setSelectedId(null);
    remember(recordEdit(historyRef.current, { kind: "delete", widget }));
  }

  async function commitSettings(widget: ResolvedWidget, patch: Record<string, unknown>): Promise<void> {
    if (!onSettings) return;
    const before = widget.settings;
    const after = { ...before, ...patch };
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const saved = await onSettings(widget.id, patch);
    remember(recordEdit(historyRef.current, {
      kind: "settings",
      widgetId: widget.id,
      before,
      after: saved ?? after,
    }));
  }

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

  async function changePresence(widget: ResolvedWidget, patch: { locked?: boolean; hidden?: boolean }): Promise<void> {
    const before = { locked: widget.locked, hidden: widget.hidden };
    const after = { locked: patch.locked ?? widget.locked, hidden: patch.hidden ?? widget.hidden };
    try {
      await onPresence(widget.id, patch);
      remember(recordEdit(historyRef.current, { kind: "presence", widgetId: widget.id, before, after }));
    } catch {
      // The saved layout is unchanged.
    }
  }

  async function changeStack(move: ZMove): Promise<void> {
    if (!selected) return;
    const before = layout.widgets.map((item) => ({ id: item.id, z: item.z }));
    const after = reorderZ(before, selected.id, move);
    try {
      await onStack(after);
      remember(recordEdit(historyRef.current, { kind: "stack", before, after }));
    } catch {
      // The saved layout is unchanged.
    }
  }

  function chooseResolution(value: string): void {
    setCustomError("");
    if (value === CUSTOM_RESOLUTION) {
      setCustomOpen(true);
      setPendingSize(null);
      setCustomWidth(String(layout.width));
      setCustomHeight(String(layout.height));
      return;
    }
    const match = CANVAS_RESOLUTIONS.find((item) => item.id === value);
    if (!match) return;
    setCustomOpen(false);
    if (match.width === layout.width && match.height === layout.height) {
      setPendingSize(null);
      return;
    }
    setPendingSize({ width: match.width, height: match.height });
  }

  function stageCustomSize(): void {
    const problem = canvasSizeProblem(customWidth, customHeight);
    if (problem) {
      setCustomError(problem);
      setPendingSize(null);
      return;
    }
    const size = readCanvasSize(customWidth, customHeight);
    if (size.width === layout.width && size.height === layout.height) {
      setCustomError("This layout is already that size.");
      setPendingSize(null);
      return;
    }
    setCustomError("");
    setPendingSize(size);
  }

  async function applyResolution(fit: "scale" | "keep"): Promise<void> {
    if (!pendingSize) return;
    const before = canvasSnapshot(layout);
    try {
      const saved = await onCanvas({ width: pendingSize.width, height: pendingSize.height, fit });
      if (!saved) return;
      remember(recordEdit(historyRef.current, { kind: "canvas", before, after: canvasSnapshot(saved) }));
      setPendingSize(null);
      setCustomError("");
    } catch {
      // The saved layout is unchanged. The form above shows the reason.
    }
  }

  const percent = Math.round(shownScale * 100);
  const fieldLabel: Record<NumberField, string> = { x: "X", y: "Y", width: "Width", height: "Height", rotation: "Rotation" };
  const resolutionValue = pendingSize
    ? resolutionChoice(pendingSize.width, pendingSize.height)
    : customOpen
      ? CUSTOM_RESOLUTION
      : resolutionChoice(layout.width, layout.height);

  return (
    <div className="layout-editor" onKeyDown={onKeyDown}>
      <div className="layout-toolbar">
        <div className="layout-tool-group layout-resolution" data-testid="layout-resolution">
          <label>
            Resolution
            <select
              data-testid="resolution"
              aria-label="Resolution"
              value={resolutionValue}
              onChange={(event) => chooseResolution(event.target.value)}
            >
              {CANVAS_RESOLUTIONS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
              <option value={CUSTOM_RESOLUTION}>Custom…</option>
            </select>
          </label>
          {customOpen ? (
            <div className="layout-resolution-custom" data-testid="resolution-custom">
              <label>
                Width
                <input
                  data-testid="resolution-width"
                  inputMode="numeric"
                  value={customWidth}
                  onChange={(event) => {
                    setCustomWidth(event.target.value);
                    setCustomError("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      stageCustomSize();
                    }
                  }}
                />
              </label>
              <label>
                Height
                <input
                  data-testid="resolution-height"
                  inputMode="numeric"
                  value={customHeight}
                  onChange={(event) => {
                    setCustomHeight(event.target.value);
                    setCustomError("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      stageCustomSize();
                    }
                  }}
                />
              </label>
              <button type="button" data-testid="resolution-apply" onClick={stageCustomSize}>Apply</button>
            </div>
          ) : null}
          <p className="form-note" data-testid="resolution-obs">
            Set the OBS browser source to {layout.width}×{layout.height}.
          </p>
          {customError ? (
            <p className="form-error" data-testid="resolution-error" role="alert">{customError}</p>
          ) : null}
        </div>
        <div className="layout-tool-group" data-testid="layout-view">
          <span>View</span>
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
            data-testid="snap"
            checked={layout.snap}
            onChange={(event) => void onCanvas({ snap: event.target.checked })}
          />
          Snap
        </label>
        <label className="layout-live">
          <input
            type="checkbox"
            data-testid="guides"
            checked={layout.guides}
            onChange={(event) => void onCanvas({ guides: event.target.checked })}
          />
          Guides
        </label>
        </div>
        <div className="layout-tool-group" data-testid="layout-test">
          <span>Test</span>
        <label className="layout-live">
          Preview test
          <select
            data-testid="preview-test"
            aria-label={previewOnStream
              ? "Preview test. The stream will also see the chosen kind."
              : "Preview test. Only this editor will see the chosen kind."}
            value=""
            onChange={(event) => {
              const kind = event.target.value;
              if (kind && onPreviewTest) void onPreviewTest(kind, previewOnStream);
            }}
          >
            <option value="">Choose</option>
            {PREVIEW_TEST_KINDS.map((kind) => (
              <option key={kind} value={kind}>{previewTestLabel(kind)}</option>
            ))}
          </select>
        </label>
        <label className="layout-live">
          <input
            type="checkbox"
            data-testid="preview-on-stream"
            checked={previewOnStream}
            onChange={(event) => setPreviewOnStream(event.target.checked)}
          />
          Also show on the stream
        </label>
        <label className="layout-live">
          <input
            type="checkbox"
            data-testid="preview-sounds"
            checked={previewSounds}
            onChange={(event) => {
              const on = event.target.checked;
              setPreviewSounds(on);
              if (onPreviewAudio) onPreviewAudio(on);
            }}
          />
          Play sounds in the preview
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
        </div>
        <div className="layout-tool-group" data-testid="layout-arrange">
          <span>Arrange</span>
        <button type="button" className="ghost" disabled={!selected} onClick={() => void changeStack("backward")}>Backward</button>
        <button type="button" className="ghost" disabled={!selected} onClick={() => void changeStack("forward")}>Forward</button>
        <button type="button" className="ghost" disabled={!selected} onClick={() => void changeStack("back")}>Back</button>
        <button type="button" className="ghost" disabled={!selected} onClick={() => void changeStack("front")}>Front</button>
        <button type="button" className="ghost" disabled={!selected} onClick={() => selected && void onDuplicate(selected.id)}>Duplicate</button>
        <button
          type="button"
          className="ghost"
          disabled={!selected || !selected.shared || selected.type === "builtin.alerts"}
          onClick={() => selected && void onUseEverywhere(selected.id)}
        >
          Use this position on every layout
        </button>
        <button type="button" className="ghost" disabled={history.undo.length === 0} onClick={() => void runUndo()}>Undo</button>
        <button type="button" className="ghost" disabled={history.redo.length === 0} onClick={() => void runRedo()}>Redo</button>
        </div>
      </div>
      {pendingSize ? (
        <div className="layout-confirm" data-testid="resolution-confirm" role="group" aria-label="Change resolution">
          <p>Change this layout to {pendingSize.width}×{pendingSize.height}?</p>
          <p className="form-note">
            Scale widgets multiplies positions by the size change. A switch between landscape and portrait keeps each widget's shape.
            Keep pixel positions leaves a box that already fits. Either way, every widget ends up on the canvas.
            Alerts fill the new canvas either way. A shared widget moves only on this layout. Other layouts keep their size.
          </p>
          <p className="form-note">
            Set the OBS browser source to {pendingSize.width}×{pendingSize.height}. Percent alert placements follow this canvas.
            A placement saved in pixels stays at those pixels.
          </p>
          <div className="form-actions">
            <button type="button" className="primary" data-testid="resolution-scale" onClick={() => void applyResolution("scale")}>Scale widgets</button>
            <button type="button" className="ghost" data-testid="resolution-keep" onClick={() => void applyResolution("keep")}>Keep pixel positions</button>
            <button type="button" className="ghost" data-testid="resolution-cancel" onClick={() => setPendingSize(null)}>Cancel</button>
          </div>
        </div>
      ) : null}
      <div className="layout-library">
        <details className="more-disclosure">
          <summary>Add</summary>
        {LIBRARY_WIDGET_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            className="ghost"
            data-testid={`add-${type}`}
            disabled={layout.widgets.length >= MAX_WIDGETS || !onAdd}
            onClick={() => void addLibraryWidget(type)}
          >
            {libraryWidgetName(type, [])}
          </button>
        ))}
        </details>
        {newestPackages(packages).map((item) => {
          const update = registryUpdates.find((row) => row.id === item.id);
          return (
            <div key={item.id} data-testid={`package-library-${item.id}`}>
              <button
                type="button"
                className="ghost"
                data-testid={`add-package-${item.id}`}
                title={creditLine(item)}
                disabled={layout.widgets.length >= MAX_WIDGETS || !onAddPackage}
                onClick={() => void addPackageWidget(item)}
              >
                {item.name}
              </button>
              <p className="form-note" data-testid={`package-credit-${item.id}`}>{creditLine(item)}</p>
              {update ? (
                <>
                  <p className="form-note" data-testid={`update-${item.id}`}>
                    Update available: {update.version}. {creditLine(update)}
                  </p>
                  <button
                    type="button"
                    className="ghost"
                    data-testid={`review-update-${item.id}`}
                    disabled={!onReviewUpdate}
                    onClick={() => void onReviewUpdate?.(item.id)}
                  >
                    Review update
                  </button>
                </>
              ) : null}
            </div>
          );
        })}
        <details className="more-disclosure">
          <summary>Packages</summary>
        <button type="button" className="ghost" data-testid="import-package" disabled={!onImportFile} onClick={() => void onImportFile?.()}>Import package</button>
        <button type="button" className="ghost" data-testid="import-folder" disabled={!onImportFolder} onClick={() => void onImportFolder?.()}>Import folder</button>
        <label>
          Package URL
          <input data-testid="package-url" value={packageUrl} onChange={(event) => setPackageUrl(event.target.value)} />
        </label>
        <label>
          Checksum
          <input data-testid="package-hash" value={packageHash} onChange={(event) => setPackageHash(event.target.value)} />
        </label>
        <button type="button" className="ghost" data-testid="import-url" disabled={!onImportUrl} onClick={() => void onImportUrl?.(packageUrl, packageHash)}>Check URL</button>
        <button type="button" className="ghost" data-testid="check-registries" disabled={!onCheckRegistries} onClick={() => void onCheckRegistries?.()}>Check for updates</button>
        {registryNotice ? <p className="form-note" data-testid="registry-notice">{registryNotice}</p> : null}
        <button type="button" className="ghost" data-testid="export-layout" disabled={!onExportLayout} onClick={() => void onExportLayout?.()}>Export layout</button>
        <button type="button" className="ghost" data-testid="export-widget" disabled={!onExportWidget || !selected?.packageId} onClick={() => selected && void onExportWidget?.(selected.id)}>Export widget</button>
        </details>
      </div>
      <div className={zoom === "fit" ? "layout-stage layout-stage-fit" : "layout-stage"} ref={stageRef}>
        <div className="layout-scaled" style={{ width: Math.floor(layout.width * shownScale), height: Math.floor(layout.height * shownScale) }}>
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
                    transform: `rotate(${box.rotation}deg)`,
                    transformOrigin: "center center",
                    pointerEvents: widget.locked ? "none" : "auto",
                    opacity: widget.hidden ? 0.35 : 1,
                  }}
                  onPointerDown={(event) => beginDrag(event, widget, "move")}
                >
                  <span className="layout-widget-name">{widget.name}</span>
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
            {guides.map((guide) => (
              <div
                key={`${guide.axis}-${guide.at}`}
                className={guide.axis === "x" ? "layout-guide layout-guide-x" : "layout-guide layout-guide-y"}
                data-testid="guide"
                style={guide.axis === "x" ? { left: guide.at * shownScale } : { top: guide.at * shownScale }}
              />
            ))}
          </div>
        </div>
      </div>
      {selected && shown ? (
        <div className="layout-fields">
          {(["x", "y", "width", "height", "rotation"] as const).map((field) => (
            <label key={field}>
              {fieldLabel[field]}
              <input
                type="number"
                data-testid={`inspector-${field}`}
                ref={(node) => { fieldNodes.current[field] = node; }}
                value={fields[field]}
                readOnly={!movable}
                onChange={(event) => changeField(field, event)}
                onBlur={(event) => commitField(field, event.currentTarget.value)}
                onKeyDown={(event) => keyField(field, event)}
              />
            </label>
          ))}
        </div>
      ) : (
        <p className="form-note">Select a widget on the canvas or in the layer list.</p>
      )}
      {selected && (isLibraryWidget(selected.type) || selected.type === "builtin.alerts" || selected.type === "builtin.speech") ? (
        <OverlayWidgetSettings
          widget={selected}
          liveValues={liveValues}
          fonts={fonts}
          onOpenAlerts={onOpenAlerts}
          onSettings={(patch) => commitSettings(selected, patch)}
          onGoalReset={async () => {
            if (!onGoalReset) return;
            const before = selected.settings;
            await onGoalReset(selected.id);
            remember(recordEdit(historyRef.current, {
              kind: "settings",
              widgetId: selected.id,
              before,
              after: { ...before, current: 0 },
            }));
          }}
          onTimer={async (command) => {
            if (onTimer) await onTimer(selected.id, command);
          }}
          onPickMedia={(kind) => onPickMedia ? onPickMedia(kind) : Promise.resolve(null)}
        />
      ) : null}
      {selected?.packageId ? (
        <OverlayPackageSettings
          widget={selected}
          packages={packages}
          onSettings={(patch) => commitSettings(selected, patch)}
          onPickMedia={(kind) => onPickMedia ? onPickMedia(kind) : Promise.resolve(null)}
          onButton={onWidgetButton ? (fieldId) => onWidgetButton(selected.id, fieldId) : undefined}
          logs={widgetLogs.filter((line) => line.id === selected.id)}
        />
      ) : null}
      <div className="layout-layers" role="listbox" aria-label="Layers">
        {layerOrder(layout.widgets).map((widget) => (
          <div
            key={widget.id}
            role="option"
            aria-selected={widget.id === selectedId}
            aria-label={widgetLabel(widget)}
            className={widget.id === selectedId ? "layout-row on" : "layout-row"}
          >
            <button type="button" className="text-button" onClick={() => setSelectedId(widget.id)}>{widget.name}</button>
            <button
              type="button"
              className="ghost"
              data-testid={`lock-${widget.type}`}
              disabled={widget.type === "builtin.alerts"}
              onClick={() => void changePresence(widget, { locked: !widget.locked })}
            >
              {widget.locked ? "Unlock" : "Lock"}
            </button>
            <button
              type="button"
              className="ghost"
              data-testid={`hide-${widget.type}`}
              onClick={() => void changePresence(widget, { hidden: !widget.hidden })}
            >
              {widget.hidden ? "Show" : "Hide"}
            </button>
            {isLibraryWidget(widget.type) || widget.packageId ? (
              <button
                type="button"
                className="ghost"
                data-testid={`remove-${widget.type}`}
                onClick={() => void removeLibraryWidget(widget)}
              >
                Delete
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <p className="form-note">{NUDGE_HINT} {ROTATE_HINT} Undo keeps the last 20 edits on this layout.</p>
    </div>
  );
}
