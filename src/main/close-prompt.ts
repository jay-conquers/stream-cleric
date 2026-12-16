/**
 * One answer for a window close and a quit that happen together.
 * After "close", later requests are allowed through.
 * After "stay", the next request asks again.
 */

export interface ClosePrompt {
  allowed(): boolean;
  request(): Promise<boolean>;
  /** Latch the close as allowed without asking again. Used when the renderer answers a prompt late, after it timed out: the user already decided, and any save already ran. */
  allow(): void;
}

export function createClosePrompt(ask: () => Promise<boolean>): ClosePrompt {
  let allowing = false;
  let pending: Promise<boolean> | null = null;
  return {
    allowed: () => allowing,
    allow() {
      allowing = true;
    },
    request() {
      if (allowing) return Promise.resolve(true);
      if (pending) return pending;
      pending = ask().then(
        (ok) => {
          pending = null;
          if (ok) allowing = true;
          return ok;
        },
        () => {
          // A prompt that throws must not trap the quit. Treat it as permission to close.
          pending = null;
          allowing = true;
          return true;
        },
      );
      return pending;
    },
  };
}

export interface ClosableWindow {
  on(event: "close", listener: (event: { preventDefault(): void }) => void): void;
  close(): void;
  isDestroyed(): boolean;
}

/** The window `close` event asks once. A yes closes for real. */
export function bindWindowClose(win: ClosableWindow, prompt: ClosePrompt): void {
  win.on("close", (event) => {
    if (prompt.allowed()) return;
    event.preventDefault();
    void prompt.request().then((ok) => {
      if (!ok || win.isDestroyed()) return;
      win.close();
    });
  });
}

export interface CloseAskChannel {
  send(): void;
  /** `fromDesk` is false for a sender that is not the app window. Those answers are ignored. */
  listen(onAnswer: (answer: unknown, fromDesk: boolean) => void): () => void;
}

/**
 * Ask the renderer. No answer before `timeoutMs` stays open, so a lost reply
 * does not throw the draft away. The caller can ask again.
 * A send that throws (the window is already gone) allows the close.
 */
export interface CloseAsker {
  ask(): Promise<boolean>;
  /**
   * Unregister the answer listener and disarm any late answer. A pending
   * ask resolves as allowed: a caller disposing the asker (its window is
   * gone or being replaced) must not be left waiting on it. Idempotent.
   */
  dispose(): void;
}

/**
 * One channel, asked many times. Unlike `askToClose`, the listener stays
 * registered after an ask times out. The renderer's leave dialog has no
 * timeout of its own, so an answer can still arrive afterwards: the user
 * clicked Save or Discard in a dialog that was still on screen, and any
 * save already ran. Dropping that answer would leave the window open with
 * no sign anything went wrong. A late "close" is reported through
 * `onLateClose` instead, so the caller can treat it as the fresh close
 * request it is. A late "stay" just disarms. Answers from a sender that
 * is not the desk are ignored, and do not disarm.
 * A send that throws (the window is already gone) allows the close.
 */
export function createCloseAsker(
  channel: CloseAskChannel,
  options: { timeoutMs?: number; onLateClose?: () => void } = {},
): CloseAsker {
  const timeoutMs = options.timeoutMs ?? 90_000;
  let pending: ((close: boolean) => void) | null = null;
  let lateArmed = false;
  let stopListening: (() => void) | null = null;
  const ensureListening = (): void => {
    if (stopListening) return;
    stopListening = channel.listen((answer, fromDesk) => {
      if (!fromDesk) return;
      if (pending) {
        if (answer === "close") pending(true);
        else if (answer === "stay") pending(false);
        return;
      }
      if (!lateArmed) return;
      lateArmed = false;
      if (answer === "close") options.onLateClose?.();
    });
  };
  return {
    dispose() {
      lateArmed = false;
      if (pending) pending(true);
      stopListening?.();
      stopListening = null;
    },
    ask() {
      ensureListening();
      lateArmed = false;
      return new Promise<boolean>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (close: boolean, timedOut = false) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (pending === finish) pending = null;
          if (timedOut) lateArmed = true;
          resolve(close);
        };
        pending = finish;
        timer = setTimeout(() => finish(false, true), timeoutMs);
        try {
          channel.send();
        } catch {
          finish(true);
        }
      });
    },
  };
}

export function askToClose(channel: CloseAskChannel, timeoutMs = 90_000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = (): void => undefined;
    const finish = (close: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      stop();
      resolve(close);
    };
    stop = channel.listen((answer, fromDesk) => {
      if (!fromDesk) return;
      if (answer === "close") finish(true);
      else if (answer === "stay") finish(false);
    });
    if (settled) return;
    timer = setTimeout(() => finish(false), timeoutMs);
    try {
      channel.send();
    } catch {
      finish(true);
    }
  });
}
