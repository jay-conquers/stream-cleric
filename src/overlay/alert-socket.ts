/** How long an open socket may sit with no server message before it is treated as dead. */
export const ALERT_SOCKET_PING_MS = 5_000;
export const ALERT_SOCKET_SILENCE_MS = 12_000;
export const ALERT_SOCKET_CONNECT_TIMEOUT_MS = 8_000;

export type AlertSocketPhase = "idle" | "connecting" | "open";

/**
 * Delay before the next `/ws/alerts` attempt.
 * Attempt 1 waits 500ms. Later attempts double until 15s.
 */
export function alertSocketRetryDelay(attempt: number): number {
  const step = Math.max(1, Math.min(8, Math.floor(attempt) || 1));
  return Math.min(15_000, 500 * 2 ** (step - 1));
}

/**
 * OBS often leaves the page's WebSocket OPEN after Stream Cleric exits.
 * No close frame arrives, so `onclose` never runs and the new process sees zero clients.
 * A handshake that never finishes does the same. The page has to drop those sockets itself.
 */
export function alertSocketShouldDrop(input: {
  phase: AlertSocketPhase;
  ageMs: number;
  silentMs: number;
}): "" | "connect-timeout" | "silence" {
  if (input.phase === "connecting" && input.ageMs >= ALERT_SOCKET_CONNECT_TIMEOUT_MS) return "connect-timeout";
  if (input.phase === "open" && input.silentMs >= ALERT_SOCKET_SILENCE_MS) return "silence";
  return "";
}
