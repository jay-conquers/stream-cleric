/**
 * The chat moderation menu is a fixed-position panel. Its height depends on
 * what it is showing (pin presets, confirm blocks, notes, errors), so callers
 * measure it instead of guessing. This keeps the whole panel inside the
 * viewport with a margin on every side and caps the height when the panel is
 * taller than the space available.
 */

export const MOD_MENU_MARGIN = 8;

export interface ModMenuAnchor {
  x: number;
  y: number;
}

export interface ModMenuSize {
  width: number;
  height: number;
}

export interface ModMenuViewport {
  width: number;
  height: number;
}

export interface ModMenuPlacement {
  left: number;
  top: number;
  /** CSS max-height to apply so an over-tall menu scrolls internally. */
  maxHeight: number;
}

export function clampModMenuPlacement(
  anchor: ModMenuAnchor,
  size: ModMenuSize,
  viewport: ModMenuViewport,
  margin: number = MOD_MENU_MARGIN,
): ModMenuPlacement {
  const availableWidth = Math.max(0, viewport.width - margin * 2);
  const availableHeight = Math.max(0, viewport.height - margin * 2);
  const width = Math.min(Math.max(0, size.width), availableWidth);
  const height = Math.min(Math.max(0, size.height), availableHeight);

  // Prefer the anchor, then shift left/up until the menu fits. When the menu
  // is taller than the viewport this collapses to top = margin and a capped
  // height, which the CSS scrolls internally.
  const maxLeft = Math.max(margin, viewport.width - margin - width);
  const maxTop = Math.max(margin, viewport.height - margin - height);
  const left = Math.min(Math.max(margin, anchor.x), maxLeft);
  const top = Math.min(Math.max(margin, anchor.y), maxTop);

  return { left, top, maxHeight: availableHeight };
}
