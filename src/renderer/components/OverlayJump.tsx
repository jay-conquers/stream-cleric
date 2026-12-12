import type { ReactNode } from "react";

/** Sub-tabs on the Overlay page. The choice is not saved. */
export const OVERLAY_PANES = [
  { id: "layout", label: "Layout" },
  { id: "look", label: "Chat look" },
  { id: "audio", label: "Audio" },
] as const;

export type OverlayPane = (typeof OVERLAY_PANES)[number]["id"];

/** A click that opens Overlay on one sub-tab, and optionally selects a widget. */
export interface OverlayFocus {
  pane: OverlayPane;
  widgetType?: string;
  token: number;
}

export function overlayFocus(pane: OverlayPane, widgetType?: string): OverlayFocus {
  return { pane, widgetType, token: Date.now() };
}

/** A button that opens Overlay on a sub-tab. */
export function OverlayJump({
  pane,
  widgetType,
  testId,
  onOpen,
  children,
}: {
  pane: OverlayPane;
  widgetType?: string;
  testId: string;
  onOpen?: (focus: OverlayFocus) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="text-button"
      data-testid={testId}
      onClick={() => onOpen?.(overlayFocus(pane, widgetType))}
    >
      {children}
    </button>
  );
}
