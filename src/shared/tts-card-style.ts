/** CSS for the speech card. Defaults match the plate that shipped before these controls. */

export type TtsWidthMode = "fixed" | "fit";
export type TtsShadowStyle = "soft" | "hard" | "none";
export type TtsMotionStyle = "smooth" | "stepped";

export const TTS_SOFT_SHADOW = "0 2px 6px #000";
export const TTS_WIDTH_FIT = "fit";

/** The layout widget fills its frame. Shrink-to-fit stays inside that frame. */
export function applySpeechFrame(card: HTMLElement): void {
  const fit = card.getAttribute("data-width-mode") === TTS_WIDTH_FIT;
  card.style.position = "absolute";
  card.style.left = "0";
  card.style.top = "0";
  card.style.margin = "0";
  card.style.transform = "none";
  if (fit) {
    card.style.width = "fit-content";
    card.style.maxWidth = "100%";
    card.style.height = "auto";
    return;
  }
  card.style.width = "100%";
  card.style.maxWidth = "100%";
  card.style.height = "100%";
}

export function ttsFillBackground(fill: string, opacity: number): string {
  const alpha = clamp01(opacity);
  if (alpha >= 1) return fill;
  const rgb = parseHex(fill);
  if (!rgb) return fill;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.round(alpha * 100) / 100})`;
}

/** fixed is the full width, capped by the plate max. fit hugs a short line up to that same cap. */
export function ttsCardBoxSize(input: {
  image: boolean;
  widthMode: TtsWidthMode;
  widthPercent: number;
  maxWidthPx: number;
}): { width: string; maxWidth: string } {
  if (input.image || input.widthMode !== "fit") {
    return {
      width: `${input.widthPercent}%`,
      maxWidth: input.image ? "none" : `${input.maxWidthPx}px`,
    };
  }
  return {
    width: "fit-content",
    maxWidth: `min(${input.widthPercent}%, ${input.maxWidthPx}px)`,
  };
}

export function ttsTextShadow(style: TtsShadowStyle): string {
  return style === "soft" ? TTS_SOFT_SHADOW : "none";
}

export function ttsOutline(on: boolean, width: number, color: string): string {
  if (!on || width <= 0) return "none";
  return `${width}px solid ${color}`;
}

/** Inset line and the hard drop shadow share box-shadow. Soft stays on the text. */
export function ttsBoxShadow(input: {
  inset: boolean;
  insetWidth: number;
  insetColor: string;
  shadow: TtsShadowStyle;
  shadowOffset: number;
  shadowColor: string;
}): string {
  const parts: string[] = [];
  if (input.inset && input.insetWidth > 0) parts.push(`inset 0 0 0 ${input.insetWidth}px ${input.insetColor}`);
  if (input.shadow === "hard") parts.push(`${input.shadowOffset}px ${input.shadowOffset}px 0 ${input.shadowColor}`);
  return parts.length > 0 ? parts.join(", ") : "none";
}

/** Smooth is the existing quarter-second ease. Stepped jumps that same move in four frames. */
export function ttsMotionTransition(style: TtsMotionStyle): string {
  const timing = style === "stepped" ? "steps(4, end)" : "ease";
  return `opacity 0.25s ${timing}, transform 0.25s ${timing}`;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

function parseHex(value: string): { r: number; g: number; b: number } | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match?.[1]) return null;
  const hex = match[1];
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}
