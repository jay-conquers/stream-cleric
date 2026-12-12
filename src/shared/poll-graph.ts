/**
 * How the poll graph is drawn on /overlay.
 * Colors are a neutral chart palette. They are not a channel's brand.
 * The desk, the overlay page, and the layout editor share these values.
 */

export const POLL_GRAPH_STYLES = ["horizontal", "vertical", "pie"] as const;

export type PollGraphStyle = (typeof POLL_GRAPH_STYLES)[number];

export const POLL_GRAPH_LABELS: Record<PollGraphStyle, string> = {
  horizontal: "Horizontal bars",
  vertical: "Vertical bars",
  pie: "Pie chart",
};

/** Neutral fills, one per option, in letter order. Eight covers A through H. */
export const POLL_GRAPH_COLORS = [
  "#7eb6ff",
  "#e2b15a",
  "#6fbfa0",
  "#d4a0c4",
  "#e09a62",
  "#8aa0c4",
  "#c4c98a",
  "#d98989",
] as const;

/** Compact box for a new Poll widget, and for the corner used when a layout has none. */
export const POLL_GRAPH_WIDTH = 420;
export const POLL_GRAPH_HEIGHT = 260;
export const POLL_GRAPH_MARGIN = 32;

/** Bar width, column height, and pie dashes ease over this. */
export const POLL_GRAPH_EASE = "280ms ease";

export function parsePollGraphStyle(value: unknown): PollGraphStyle {
  return value === "vertical" || value === "pie" || value === "horizontal" ? value : "horizontal";
}

export function pollGraphColor(index: number): string {
  const color = POLL_GRAPH_COLORS[index];
  return color ?? POLL_GRAPH_COLORS[0];
}

export interface PollPieSlice {
  index: number;
  color: string;
  /** Share of the circle, 0–100, to one decimal. The slices add up to 100. */
  length: number;
  /**
   * Stroke-dashoffset for a circle whose pathLength is 100.
   * The circle starts at 3 o'clock. 25 puts the first wedge at 12 o'clock.
   */
  offset: number;
}

/**
 * Pie wedges from vote counts. A poll with no votes yet splits the circle
 * evenly so every option is visible. Lengths are tenths and sum to 100.
 */
export function pollPieSlices(votes: readonly number[]): PollPieSlice[] {
  const safe = votes.map((vote) => (typeof vote === "number" && vote > 0 ? vote : 0));
  if (safe.length === 0) return [];
  const total = safe.reduce((sum, vote) => sum + vote, 0);
  const raw = total <= 0 ? safe.map(() => 100 / safe.length) : safe.map((vote) => (vote / total) * 100);
  const lengths = raw.map(tenth);
  const drift = tenth(100 - lengths.reduce((sum, length) => sum + length, 0));
  if (drift !== 0) {
    let biggest = 0;
    for (let index = 1; index < lengths.length; index += 1) {
      if ((lengths[index] ?? 0) > (lengths[biggest] ?? 0)) biggest = index;
    }
    lengths[biggest] = tenth((lengths[biggest] ?? 0) + drift);
  }
  let cursor = 0;
  return lengths.map((length, index) => {
    const slice: PollPieSlice = {
      index,
      color: pollGraphColor(index),
      length,
      offset: tenth(25 - cursor),
    };
    cursor += length;
    return slice;
  });
}

/** Bottom-left corner. The default chat column sits on the right, so this stays out of it. */
export function applyPollFallbackBox(root: HTMLElement): void {
  root.style.position = "absolute";
  root.style.left = `${POLL_GRAPH_MARGIN}px`;
  root.style.bottom = `${POLL_GRAPH_MARGIN}px`;
  root.style.right = "auto";
  root.style.top = "auto";
  root.style.transform = "none";
  root.style.width = `${POLL_GRAPH_WIDTH}px`;
  root.style.maxWidth = "36%";
  root.style.zIndex = "6";
  root.style.pointerEvents = "none";
}

function tenth(value: number): number {
  return Math.round(value * 10) / 10;
}
