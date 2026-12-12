/**
 * Built-in widgets added from the library.
 * Placement, goal math, event-list lines, and timer text live here so the
 * desk and the tests share one result. Media bytes stay in the main process.
 */

import { ACTION_KIND_LABELS } from "./actions-form";
import {
  MAX_WIDGETS,
  TIMER_DURATION_DEFAULT,
  type LayoutWidget,
  type OverlayLayoutFile,
  type WidgetTransform,
} from "./overlay-layout";
import { POLL_GRAPH_HEIGHT, POLL_GRAPH_MARGIN, POLL_GRAPH_WIDTH } from "./poll-graph";
import type { StreamEventKind } from "./stream-event";

export const LIBRARY_WIDGET_TYPES = [
  "builtin.event-list",
  "builtin.goal",
  "builtin.label",
  "builtin.image",
  "builtin.video",
  "builtin.timer",
  "builtin.now-playing",
  "builtin.poll",
  "builtin.shoutout",
] as const;

export type LibraryWidgetType = (typeof LIBRARY_WIDGET_TYPES)[number];

export const EVENT_LIST_LIMIT = 25;
export const DECORATIVE_VIDEO_CAP = 2;
export const LAYOUT_IMAGE_BYTES = 4 * 1024 * 1024;
export const LAYOUT_VIDEO_BYTES = 12 * 1024 * 1024;
export const LAYOUT_AUDIO_BYTES = 5 * 1024 * 1024;
export const DEFAULT_EVENT_KINDS = ["follow", "sub", "cheer", "raid", "tip"] as const;

const LIBRARY_NAMES: Record<LibraryWidgetType, string> = {
  "builtin.event-list": "Event list",
  "builtin.goal": "Goal",
  "builtin.label": "Label",
  "builtin.image": "Image",
  "builtin.video": "Video",
  "builtin.timer": "Timer",
  "builtin.now-playing": "Now playing",
  "builtin.poll": "Poll",
  "builtin.shoutout": "Shoutout clip",
};

const SUB_KINDS = new Set(["sub", "resub", "gift"]);

export function isLibraryWidget(type: string): type is LibraryWidgetType {
  return (LIBRARY_WIDGET_TYPES as readonly string[]).includes(type);
}

export function addWidgetProblem(type: string, count: number): string | null {
  if (!isLibraryWidget(type)) return "That widget is not in this library.";
  if (count >= MAX_WIDGETS) return "This layout already has 32 widgets.";
  return null;
}

export function libraryWidgetName(type: string, used: readonly string[]): string {
  const base = isLibraryWidget(type) ? LIBRARY_NAMES[type] : "Widget";
  if (!used.includes(base)) return base;
  for (let n = 2; n < 100; n += 1) {
    const name = `${base} ${n}`.slice(0, 80);
    if (!used.includes(name)) return name;
  }
  return base.slice(0, 80);
}

export function defaultWidgetSize(type: string): { width: number; height: number } {
  if (type === "builtin.label") return { width: 480, height: 80 };
  if (type === "builtin.poll") return { width: POLL_GRAPH_WIDTH, height: POLL_GRAPH_HEIGHT };
  if (type === "builtin.shoutout") return { width: 640, height: 420 };
  return { width: 320, height: 180 };
}

/**
 * Bottom-left corner, inset from the edges. A saved poll keeps its own box.
 * This is only the spot a newly added Poll widget starts in.
 * If that corner already holds another widget's center, step up and to the right twice.
 */
export function placePollWidget(
  canvas: { width: number; height: number },
  existing: readonly WidgetTransform[],
): WidgetTransform {
  const width = Math.min(POLL_GRAPH_WIDTH, Math.max(160, canvas.width - POLL_GRAPH_MARGIN * 2));
  const height = Math.min(POLL_GRAPH_HEIGHT, Math.max(120, canvas.height - POLL_GRAPH_MARGIN * 2));
  let x = POLL_GRAPH_MARGIN;
  let y = Math.max(0, canvas.height - height - POLL_GRAPH_MARGIN);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const spot = { x, y, width, height };
    if (!existing.some((box) => coversCenter(spot, box))) break;
    x += 24;
    y = Math.max(0, y - 24);
  }
  return { x, y, width, height, rotation: 0 };
}

export function freshLibrarySettings(type: LibraryWidgetType): Record<string, unknown> {
  if (type === "builtin.event-list") return { kinds: [...DEFAULT_EVENT_KINDS] };
  if (type === "builtin.timer") return { mode: "countdown", durationSec: TIMER_DURATION_DEFAULT };
  if (type === "builtin.label") return { text: "Label" };
  return {};
}

/** Center the new box. Step 24 px, twice, when that box covers an existing center. */
export function placeWidgetBox(
  canvas: { width: number; height: number },
  size: { width: number; height: number },
  existing: readonly WidgetTransform[],
): WidgetTransform {
  let x = Math.round((canvas.width - size.width) / 2);
  let y = Math.round((canvas.height - size.height) / 2);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const spot = { x, y, width: size.width, height: size.height };
    if (!existing.some((box) => coversCenter(spot, box))) break;
    x += 24;
    y += 24;
  }
  return { x, y, width: size.width, height: size.height, rotation: 0 };
}

function coversCenter(
  spot: { x: number; y: number; width: number; height: number },
  box: WidgetTransform,
): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return cx >= spot.x && cx <= spot.x + spot.width && cy >= spot.y && cy <= spot.y + spot.height;
}

export interface GoalEventInput {
  kind: string;
  amount: { display: string; minor: number } | null;
}

export interface GoalSettingsInput {
  kind: string;
  current: number;
  resetOnStreamStart: boolean;
}

/** Next goal value. Cheer and tip add a parsed amount. Stream end does not reset. */
export function nextGoalCurrent(goal: GoalSettingsInput, event: GoalEventInput): number {
  const current = clampGoal(goal.current);
  if (event.kind === "stream.online" && goal.resetOnStreamStart) return 0;
  const add = goalDelta(goal.kind, event);
  if (add === 0) return current;
  return clampGoal(current + add);
}

function goalDelta(kind: string, event: GoalEventInput): number {
  if (kind === "custom" || event.kind === "stream.online" || event.kind === "stream.offline") return 0;
  if (kind === "sub") {
    if (!SUB_KINDS.has(event.kind)) return 0;
    return 1;
  }
  if (event.kind !== kind) return 0;
  if (event.kind === "cheer" || event.kind === "tip") return parsedAmount(event.amount);
  return 1;
}

/** The first non-negative number in the scrubbed display. Anything else counts as 1. */
export function parsedAmount(amount: { display: string } | null): number {
  if (!amount) return 1;
  const match = amount.display.match(/-?\d+(?:\.\d+)?/);
  if (!match) return 1;
  const value = Number(match[0]);
  if (!Number.isFinite(value) || value < 0) return 1;
  return Math.max(0, Math.round(value));
}

function clampGoal(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1_000_000_000, Math.max(0, Math.round(value)));
}

export interface GoalChange {
  id: string;
  current: number;
}

/** Update every goal. Returns null when nothing changed. The event text is not stored. */
export function applyGoalEvent(
  file: OverlayLayoutFile,
  event: GoalEventInput,
): { file: OverlayLayoutFile; rows: GoalChange[] } | null {
  const next = structuredClone(file);
  const rows: GoalChange[] = [];
  const visit = (widget: LayoutWidget) => {
    if (widget.type !== "builtin.goal") return;
    const settings = widget.settings;
    const current = typeof settings.current === "number" ? settings.current : 0;
    const kind = typeof settings.kind === "string" ? settings.kind : "follow";
    const updated = nextGoalCurrent(
      { kind, current, resetOnStreamStart: settings.resetOnStreamStart === true },
      event,
    );
    if (updated === current) return;
    settings.current = updated;
    rows.push({ id: widget.id, current: updated });
  };
  for (const widget of next.sharedWidgets) visit(widget);
  for (const layout of next.layouts) {
    for (const widget of layout.widgets) visit(widget);
  }
  return rows.length > 0 ? { file: next, rows } : null;
}

export interface EventListInput {
  kind: string;
  actor: { displayName: string };
  title: string;
  text: string;
  amount: { display: string } | null;
  count: number;
}

/** One row of scrubbed fields. The caller sets this as text, never as HTML. */
export function eventListLine(event: EventListInput): string {
  const label = ACTION_KIND_LABELS[event.kind as StreamEventKind] ?? event.kind;
  const parts = [label, event.actor.displayName.trim()];
  if (event.count > 1) parts.push(String(event.count));
  if (event.amount?.display.trim()) parts.push(event.amount.display.trim());
  if (event.title.trim()) parts.push(event.title.trim());
  if (event.text.trim()) parts.push(event.text.trim());
  return parts.filter(Boolean).join(" ");
}

export function rememberEvents<T>(events: readonly T[], event: T, limit = EVENT_LIST_LIMIT): T[] {
  const next = [...events, event];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function formatTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  return `${minutes}:${ss}`;
}

export function timerDisplayMs(input: {
  mode: string;
  durationSec: number;
  elapsedMs: number;
  running: boolean;
  at: number;
  now: number;
  streamOnlineAt: number;
}): number {
  if (input.mode === "uptime") {
    return input.streamOnlineAt > 0 ? Math.max(0, input.now - input.streamOnlineAt) : 0;
  }
  const elapsed = input.elapsedMs + (input.running ? Math.max(0, input.now - input.at) : 0);
  if (input.mode === "countdown") return Math.max(0, input.durationSec * 1000 - elapsed);
  return Math.max(0, elapsed);
}

export function nowPlayingName(timerId: string, cue: { timerId: string; name: string } | null): string {
  if (!cue?.name) return "";
  if (timerId && timerId !== cue.timerId) return "";
  return cue.name;
}

export function mediaLimitMessage(kind: "image" | "video" | "audio", bytes: number): string {
  const limit = kind === "image" ? LAYOUT_IMAGE_BYTES : kind === "video" ? LAYOUT_VIDEO_BYTES : LAYOUT_AUDIO_BYTES;
  return `That ${kind} is ${bytes} bytes (${formatMib(bytes)}). The limit is ${limit} bytes (${formatMib(limit)}).`;
}

function formatMib(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return `${mib >= 10 ? mib.toFixed(0) : mib.toFixed(1)} MiB`;
}
