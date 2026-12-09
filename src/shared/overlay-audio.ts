/** Master for redeem and action audio on the overlay. 1 keeps each item's own level. */

export const DEFAULT_ALERT_VOLUME = 1;

export function clampAlertVolume(value: unknown, fallback = DEFAULT_ALERT_VOLUME): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(1, Math.max(0, Math.round(numeric * 100) / 100));
}

/** Item level times the alert slider. Both are 0–1. A master of 1 leaves the item alone. */
export function mixAlertVolume(item: number, master: number): number {
  const level = Number.isFinite(item) ? Math.min(1, Math.max(0, item)) : 0;
  const gain = clampAlertVolume(master);
  return Math.min(1, Math.max(0, level * gain));
}

export interface OverlayAudioFile {
  version: 1;
  alerts: number;
  /** Shoutout clip video. The official embed player cannot use this. */
  shoutouts: number;
}

export function normalizeOverlayAudio(value: unknown): OverlayAudioFile {
  const row = value && typeof value === "object" ? (value as { alerts?: unknown; shoutouts?: unknown }) : {};
  return { version: 1, alerts: clampAlertVolume(row.alerts), shoutouts: clampAlertVolume(row.shoutouts) };
}
