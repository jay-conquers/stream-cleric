/**
 * One answer for a window close and a quit that happen together.
 * After "close", later requests are allowed through.
 * After "stay", the next request asks again.
 */

export interface ClosePrompt {
  allowed(): boolean;
  request(): Promise<boolean>;
}

export function createClosePrompt(ask: () => Promise<boolean>): ClosePrompt {
  let allowing = false;
  let pending: Promise<boolean> | null = null;
  return {
    allowed: () => allowing,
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
