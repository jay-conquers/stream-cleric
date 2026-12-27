/**
 * What a page does after a socket upgrade fails (design §4).
 *
 * A 401 (or a socket that closes before opening) reloads the document, at most
 * once per ten seconds. A 503 is a pool refusal: the page backs off at socket
 * level and keeps its document. A framed sub-document cannot reload itself; it
 * bubbles `sc-auth-failed` to the parent instead. The parent (the combined
 * page) reloads its top document.
 */

export const AUTH_RELOAD_MIN_MS = 10_000;

export const AUTH_FAILED_MESSAGE = "sc-auth-failed";

export type SocketFailureAction = "reload" | "bubble" | "backoff";

export interface SocketFailurePlan {
  action: SocketFailureAction;
  /** Set only when the caller should record a reload; otherwise keep the old value. */
  reloadAt?: number;
}

/**
 * Decide one failed attempt. `status` is the result of the short HTTP probe
 * (`/overlay/socket-status`); null means the probe itself failed. A 503 always
 * backs off. Anything else is treated as the §4 reload case, rate-limited.
 */
export function socketFailureAction(input: {
  framed: boolean;
  status: number | null;
  now: number;
  lastReloadAt: number;
}): SocketFailurePlan {
  if (input.status === 503) return { action: "backoff" };
  if (input.framed) return { action: "bubble" };
  if (input.now - input.lastReloadAt < AUTH_RELOAD_MIN_MS) return { action: "backoff" };
  return { action: "reload", reloadAt: input.now };
}

/** True when a document reload is allowed at `now`. */
export function authReloadAllowed(now: number, lastReloadAt: number): boolean {
  return now - lastReloadAt >= AUTH_RELOAD_MIN_MS;
}

/**
 * The trust decision for an `sc-auth-failed` message (#805): a message is acted
 * on only when it came from this app's own origin. Every legitimate poster is
 * this app's own framed sub-document, served from the same loopback origin, so
 * an installed widget (or any other same-window page) posting the message from
 * a different origin must not be able to force a reload.
 */
export function authFailedMessageTrusted(origin: string, ownOrigin: string): boolean {
  return origin === ownOrigin;
}
