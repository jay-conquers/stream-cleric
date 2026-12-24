import type { YoutubeDeskState } from "./youtube/desk-state";

/**
 * One connect button's decision when a login may already be waiting.
 *
 * A pending login holds no tokens, so replacing this surface's own stale
 * attempt is safe and needs no confirmation. A login for another purpose
 * belongs to another button: the caller passes `pending: false` for it and
 * the attempt is left alone.
 */
export async function beginOrRecoverLogin<T>(options: {
  /** True only when this surface's own login is still waiting. */
  pending: boolean;
  /** Cancels that waiting attempt. Called only when `pending` is true. */
  cancel: () => void | Promise<unknown>;
  /** Starts a fresh login. Always called, after a cancel when one was needed. */
  begin: () => Promise<T>;
}): Promise<T> {
  if (options.pending) await options.cancel();
  return options.begin();
}

/**
 * A YouTube desk login belongs to the button that started it. Reconnect and
 * Connect on the channel card own `desk`; the bot card owns `bot`; the
 * optional member-count login owns `members`.
 */
export function youtubeLoginPending(
  desk: Pick<YoutubeDeskState, "login" | "purpose"> | null | undefined,
  purpose: YoutubeDeskState["purpose"],
): boolean {
  return Boolean(desk?.login) && desk?.purpose === purpose;
}
