/** Shown when Send test alert runs and no OBS browser source is on /ws/alerts. */
export const ALERT_OVERLAY_OFFLINE = "Overlay isn't connected — refresh the Stream Cleric browser source in OBS";

export interface AlertOverlayStatus {
  connected: boolean;
  count: number;
}

/** `count` is how many pages are currently on `/ws/alerts`. */
export function describeAlertOverlay(count: number): AlertOverlayStatus {
  const safe = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return { connected: safe > 0, count: safe };
}

/** Short line for the Alerts page. A single source stays uncounted. */
export function alertOverlayLabel(status: AlertOverlayStatus | null): string {
  if (!status) return "Checking overlay…";
  if (!status.connected) return "Overlay not connected";
  if (status.count === 1) return "Overlay connected";
  return `Overlay connected (${status.count})`;
}

/** Application ping from the overlay page. Protocol pings are invisible to that page. */
export function isAlertPing(text: string): boolean {
  try {
    const message = JSON.parse(text) as { type?: unknown };
    return message?.type === "alert-ping";
  } catch {
    return false;
  }
}

/** Application ping from the speech overlay. Answers with `tts-pong` on `/ws/tts`. */
export function isTtsPing(text: string): boolean {
  try {
    const message = JSON.parse(text) as { type?: unknown };
    return message?.type === "tts-ping";
  } catch {
    return false;
  }
}
